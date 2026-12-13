#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { collect } from './metrics'
import { metricsEndpoint, startReporter } from './reporter'

/**
 * `statushq-agent` - the no-code path.
 *
 * A Stacks app can import the library and push from its own scheduler, but a
 * plain box with cron should not have to write a sampler loop to report CPU.
 * This is the equivalent of what the Laravel package gets from its service
 * provider: install, set two variables, done.
 */

const USAGE = `statushq-agent - report host metrics to StatusHQ

Usage:
  statushq-agent report [options]     Take one sample and send it
  statushq-agent watch  [options]     Sample and send on an interval

Options:
  --url <url>        StatusHQ base URL      (env STATUSHQ_URL, default https://statushq.org)
  --token <token>    Server metrics token   (env STATUSHQ_TOKEN)
  --mount <path>     Filesystem to measure  (default /)
  --host <name>      Overrides the hostname reported with each sample
  --interval <secs>  watch only             (default 60)
  --dry              Print the sample instead of sending it
  --help

The token is on the Server's Agent setup card. It identifies the Server, so
treat it the way you would an API key.

Cron:
  * * * * * statushq-agent report --token $STATUSHQ_TOKEN
`

interface Flags { [key: string]: string | boolean }

export function parseArgs(argv: string[]): { command: string, flags: Flags } {
  const [command = 'report', ...rest] = argv
  const flags: Flags = {}

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (!arg.startsWith('--'))
      continue

    const eqIdx = arg.indexOf('=')
    if (eqIdx > 2) {
      const key = arg.slice(2, eqIdx)
      flags[key] = arg.slice(eqIdx + 1)
      continue
    }

    const key = arg.slice(2)
    const next = rest[i + 1]
    // A flag followed by another flag (or nothing) is a boolean, so `--dry`
    // does not silently swallow the argument after it.
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true
    }
    else {
      flags[key] = next
      i++
    }
  }

  return { command, flags }
}

function stringFlag(flags: Flags, key: string, fallback = ''): string {
  const value = flags[key]
  return typeof value === 'string' ? value : fallback
}

export async function run(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  const { command, flags } = parseArgs(argv)

  if (flags.help || command === 'help') {
    console.log(USAGE)
    return 0
  }

  const url = stringFlag(flags, 'url', env.STATUSHQ_URL ?? 'https://statushq.org')
  const token = stringFlag(flags, 'token', env.STATUSHQ_TOKEN ?? '')
  const mount = stringFlag(flags, 'mount', '/')
  const host = stringFlag(flags, 'host') || undefined

  if (command !== 'report' && command !== 'watch') {
    console.error(`Unknown command "${command}".\n\n${USAGE}`)
    return 2
  }

  if (!flags.dry && token === '') {
    console.error('No token. Pass --token or set STATUSHQ_TOKEN. Find it on the Server\'s Agent setup card.')
    return 2
  }

  if (command === 'watch') {
    const seconds = Number(stringFlag(flags, 'interval', '60'))
    const reporter = startReporter({
      url,
      token,
      host,
      mount,
      intervalMs: (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000,
      unref: false,
      dryRun: Boolean(flags.dry),
    })

    // Resolve cleanly on SIGINT/SIGTERM while keeping the event loop alive via
    // unref: false on the reporter interval (avoids Node.js exit code 13).
    return await new Promise<number>((resolveExit) => {
      const stop = () => {
        reporter.stop()
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
        resolveExit(0)
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
    })
  }

  // One-shot: both CPU readings are taken here, a second apart. Fine for cron,
  // wrong inside a server - that is what startReporter is for.
  const metrics = await collect({ mount })
  const payload = { ...metrics, ...(host === undefined ? {} : { host }) }

  if (flags.dry) {
    console.log(JSON.stringify(payload, null, 2))
    return 0
  }

  try {
    const response = await fetch(metricsEndpoint(url, token), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    })

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '')
      console.error(`Ingest responded ${response.status}: ${bodyText.slice(0, 300)}`)
      return 1
    }
    await response.body?.cancel?.().catch(() => {})
    return 0
  }
  catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    console.error(`Ingest request failed: ${msg.replaceAll(token, '[redacted]')}`)
    return 1
  }
}

function isLaunchedAsScript(): boolean {
  if (!process.argv[1])
    return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
  }
  catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  }
}

if (import.meta.main || isLaunchedAsScript())
  process.exit(await run(process.argv.slice(2)))

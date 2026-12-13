import type { FileReader, HostSample } from './metrics'
import { createCollector, isReportable, toIngestPayload } from './metrics'

/**
 * The push side: report host metrics to StatusHQ on an interval.
 *
 * Push is what a pull endpoint cannot do — it works on a box with no inbound
 * HTTP, behind NAT, and it keeps reporting while the web app itself is down.
 * Each host carries its own token, so three nodes behind a load balancer are
 * three distinct series rather than whichever one happened to answer.
 */

export interface ReporterOptions {
  /** StatusHQ base URL, e.g. https://statushq.org */
  url: string
  /** The Server's metrics token (Agent setup card on the Server page). */
  token: string
  intervalMs?: number
  mount?: string
  /** Overrides the hostname reported with each sample. */
  host?: string
  files?: FileReader
  /** Whether to unref the interval timer (default true for embedded callers, false for CLI watch). */
  unref?: boolean
  /** When true, prints payloads to stdout instead of pushing over HTTP. */
  dryRun?: boolean
  /** Called when a push fails; defaults to a console.warn. */
  onError?: (error: Error) => void
}

export interface Reporter {
  /** Push one sample immediately. Resolves false when nothing was sent. */
  send: () => Promise<boolean>
  stop: () => void
}

export function metricsEndpoint(url: string, token: string): string {
  return `${url.replace(/\/+$/, '')}/api/agent/${encodeURIComponent(token)}/metrics`
}

async function push(endpoint: string, sample: HostSample, token: string): Promise<boolean> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(toIngestPayload(sample)),
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 200)
    const msg = `HTTP ${response.status}${detail ? `: ${detail}` : ''}`
    throw new Error(token ? msg.replaceAll(token, '[redacted]') : msg)
  }
  await response.body?.cancel?.().catch(() => {})
  return true
}

/**
 * Start reporting. Returns a handle; call `stop()` on shutdown.
 *
 * The first tick sends nothing on purpose. CPU usage is a rate and needs two
 * counter readings to exist; a number derived from one reading is the box's
 * average since boot, which on a machine that has been idle all week and is
 * pinned right now reads as roughly zero - indistinguishable from a genuinely
 * idle box, so nobody would ever catch that it was invented.
 */
export function startReporter(options: ReporterOptions): Reporter {
  const endpoint = metricsEndpoint(options.url, options.token)
  const onError = options.onError ?? ((error: Error) => console.warn(`[statushq] metrics push failed: ${error.message}`))
  const collector = createCollector({ mount: options.mount, files: options.files, host: options.host })
  let inFlight = false

  const send = async (): Promise<boolean> => {
    if (inFlight)
      return false
    inFlight = true
    try {
      const sample = collector.collect()
      if (!isReportable(sample))
        return false

      if (options.dryRun) {
        console.log(JSON.stringify(toIngestPayload(sample), null, 2))
        return true
      }

      return await push(endpoint, sample, options.token)
    }
    catch (error) {
      const raw = error instanceof Error ? error : new Error(String(error))
      const safeMessage = options.token ? raw.message.replaceAll(options.token, '[redacted]') : raw.message
      onError(safeMessage === raw.message ? raw : new Error(safeMessage))
      return false
    }
    finally {
      inFlight = false
    }
  }

  const timer = setInterval(() => { void send() }, options.intervalMs ?? 60_000)
  if (options.unref !== false)
    (timer as { unref?: () => void }).unref?.()

  // Establishes the CPU baseline rather than reporting; the tick after this
  // one is the first with a rate to send.
  void send()

  return { send, stop: () => clearInterval(timer) }
}

#!/usr/bin/env bun
/**
 * Build, verify, package (gzip -9, COPYFILE_DISABLE=1), and publish this
 * Stacks native desktop app to the Pantry binary registry (`registry.pantry.dev`)
 * using the authenticated staged-upload + malware-scan API.
 *
 * Usage:
 *   PANTRY_TOKEN=... bun scripts/publish-desktop-pantry.ts [--skip-build] [--target darwin-arm64]
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { loadWebviewDesktop } from '@stacksjs/desktop-build'

const root = process.cwd()
const args = new Set(process.argv.slice(2))
const skipBuild = args.has('--skip-build')
const targetIdx = process.argv.indexOf('--target')
const target = targetIdx > -1 && process.argv[targetIdx + 1] ? process.argv[targetIdx + 1]! : 'darwin-arm64'

function loadToken(): string {
  if (process.env.PANTRY_TOKEN?.trim())
    return process.env.PANTRY_TOKEN.trim()
  const fallback = join(homedir(), '.config', 'pantry', 'hq-desktop-publisher.env')
  if (existsSync(fallback)) {
    const match = /^PANTRY_TOKEN=(.+)$/m.exec(readFileSync(fallback, 'utf8'))
    if (match?.[1])
      return match[1].trim().replace(/^["']|["']$/g, '')
  }
  throw new Error('PANTRY_TOKEN is required (env var or ~/.config/pantry/hq-desktop-publisher.env)')
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((res, rej) => {
    const stream = createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.once('end', res)
    stream.once('error', rej)
  })
  return hash.digest('hex')
}

async function main() {
  // The resolved config: appName and homepage are inferred, not written in config/desktop.ts.
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version?: string }
  const webview = await loadWebviewDesktop(root, pkg.version)
  if (!webview?.appName || !webview?.homepage)
    throw new Error('config/desktop.ts must resolve a webview appName and homepage')

  const appName = String(webview.appName)
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const domain = new URL(String(webview.homepage)).hostname
  const version = String(webview.version || '1.0.0')
  const registryUrl = (process.env.PANTRY_REGISTRY_URL || 'https://registry.pantry.dev').replace(/\/+$/, '')
  const token = loadToken()

  const identity = process.env.DESKTOP_SIGNING_IDENTITY?.trim() || ''
  if (!skipBuild) {
    console.log(`[pantry-release] Building ${appName} v${version} (${target})...`)
    execFileSync('bun', ['scripts/build-desktop-thin.ts', ...(identity ? ['--identity', identity] : [])], { cwd: root, stdio: 'inherit', env: process.env })
  }

  const appBundle = resolve(root, `storage/framework/desktop/webview/${target}/${appName}.app`)
  if (!existsSync(appBundle))
    throw new Error(`Built app bundle not found at ${appBundle}`)

  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--verify', '--deep', '--strict', appBundle], { stdio: 'inherit' })
  }

  const stage = mkdtempSync(join(tmpdir(), `pantry-desktop-${slug}-`))
  try {
    const prefix = join(stage, 'prefix')
    mkdirSync(join(prefix, 'bin'), { recursive: true })
    execFileSync('ditto', [appBundle, join(prefix, `${appName}.app`)], { stdio: 'inherit' })
    symlinkSync(`../${appName}.app/Contents/MacOS/${appName}`, join(prefix, 'bin', slug))

    const filename = `${domain.replace(/\//g, '-')}-${version}.tar.gz`
    const tarball = join(stage, filename)
    // Pipe tar -> gzip -9 with pipefail so tar errors are never masked by gzip
    execFileSync('bash', ['-c', `set -euo pipefail; COPYFILE_DISABLE=1 tar -cf - -C "$1" . | gzip -9 > "$2"`, '--', prefix, tarball], {
      stdio: 'inherit',
    })

    const size = statSync(tarball).size
    const sha256 = await sha256File(tarball)
    console.log(`[pantry-release] Packed ${filename}: ${(size / (1024 * 1024)).toFixed(2)} MB (sha256=${sha256.slice(0, 12)}...)`)

    const auth = { Authorization: `Bearer ${token}` }
    const initRes = await fetch(`${registryUrl}/api/v1/binaries/uploads`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        domain,
        version,
        platforms: [target],
        filename,
        size,
        sha256,
      }),
    })
    const initiated = await initRes.json().catch(() => ({})) as any
    if (!initRes.ok || !initiated.uploadId || !initiated.uploadUrl)
      throw new Error(`Initiate failed (HTTP ${initRes.status}): ${initiated.error || JSON.stringify(initiated)}`)

    const uploadArgs = ['-fS', '--http1.1', '--connect-timeout', '30', '--speed-limit', '1024', '--speed-time', '60', '--retry', '3', '-H', 'Expect:', '-X', 'PUT']
    for (const [k, v] of Object.entries(initiated.uploadHeaders || {}))
      uploadArgs.push('-H', `${k}: ${String(v)}`)
    uploadArgs.push('-T', tarball, initiated.uploadUrl)
    console.log(`[pantry-release] Uploading ${(size / (1024 * 1024)).toFixed(2)} MB to ${new URL(initiated.uploadUrl).host}...`)
    execFileSync('curl', uploadArgs, { stdio: ['ignore', 'ignore', 'inherit'] })

    console.log(`[pantry-release] Waiting for malware scan & promotion...`)
    const deadline = Date.now() + 15 * 60_000
    let attempt = 0
    while (Date.now() < deadline) {
      attempt++
      const compRes = await fetch(`${registryUrl}/api/v1/binaries/uploads/complete`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId: initiated.uploadId }),
      }).catch(() => null)
      const body = compRes ? await compRes.json().catch(() => ({})) as any : null
      if (compRes?.ok && body?.success) {
        if (body.scan?.verdict !== 'clean' || body.scan?.artifactSha256 !== sha256)
          throw new Error(`Invalid scan attestation: ${JSON.stringify(body.scan)}`)
        console.log(`[pantry-release] Published ${domain}@${version} (${target}) — scan verdict: ${body.scan.verdict}`)
        return
      }
      if (compRes && (compRes.status === 401 || compRes.status === 403 || compRes.status === 404 || compRes.status === 422))
        throw new Error(`Registry scan completion rejected (HTTP ${compRes.status}): ${body?.error || JSON.stringify(body)}`)
      const waitMs = Math.min(15_000, 1500 * attempt)
      await new Promise(r => setTimeout(r, waitMs))
    }
    throw new Error('Timed out waiting for registry binary scan completion')
  }
  finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

await main()

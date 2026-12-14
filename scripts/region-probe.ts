#!/usr/bin/env bun
/**
 * Regional probe (stacksjs/status#1 Phase 11, push-probe topology).
 *
 * Runs on a remote check region's box (e.g. a GCP e2-micro in Frankfurt or
 * Singapore), NOT on the primary. It is deliberately self-contained (zero
 * framework imports, no database, no shared queue) so a new region is just
 * this one file plus a systemd timer. Each run:
 *
 *   1. GET  {PRIMARY_URL}/api/regions/{token}/monitors  -> the monitors to probe
 *   2. runs each check locally from this region's network vantage point
 *   3. POST {PRIMARY_URL}/api/regions/{token}/results   -> region-tagged results
 *
 * The primary's EvaluateMonitorConsensus job then weighs this region's vote
 * against the others. This box never decides up/down or touches incidents -
 * it only reports what it observed, mirroring RunUptimeCheck / RunHealthCheck /
 * RunTcpPortCheck / RunPingCheck.
 *
 * Config (env):
 *   PRIMARY_URL             e.g. https://statushq.org       (required)
 *   REGIONAL_INGEST_TOKEN   shared secret with the primary  (required)
 *   WORKER_REGION           region tag, e.g. eu-central     (default: us-east)
 *   PROBE_TIMEOUT_MS        per-check timeout               (default: 15000)
 *
 * Run once per invocation; schedule with a 60s systemd timer. Exit code is
 * non-zero only on a fatal setup error (missing config, primary unreachable)
 * so systemd surfaces real outages of the probe itself, not target-down data.
 */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import process from 'node:process'

export type ProbeStatus = 'up' | 'down' | 'degraded'

export interface ProbeMonitor {
  id: number
  type: string
  url: string
  config: string | null
  check_interval_seconds?: number
}

export interface ProbeResult {
  monitor_id: number
  status: ProbeStatus
  response_time_ms: number | null
  status_code: number | null
  message: string
  metadata: string
  checked_at: string
}

const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa']
const PROBE_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
const MAX_REDIRECTS = 5
const DEFAULT_MAX_AGE_SECONDS = 600
export const INGEST_BATCH_SIZE = 500

function allowPrivateTargets(): boolean {
  const raw = String(process.env.ALLOW_PRIVATE_MONITOR_TARGETS ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}

function parseIpv4(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4)
    return null
  let n = 0
  for (const part of parts) {
    if (!/^\d+$/.test(part))
      return null
    const octet = Number(part)
    if (octet < 0 || octet > 255)
      return null
    n = (n * 256) + octet
  }
  return n
}

function inIpv4Cidr(ipNum: number, base: string, prefix: number): boolean {
  const baseNum = parseIpv4(base)
  if (baseNum === null)
    return false
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0
  return ((ipNum & mask) >>> 0) === ((baseNum & mask) >>> 0)
}

/**
 * Blocks loopback, link-local (including 169.254.169.254 cloud metadata),
 * RFC1918 private ranges, CGNAT, multicast, reserved, and IPv6 ULA/link-local.
 */
export function isPrivateIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase()
  if (!cleaned)
    return true

  if (cleaned.startsWith('::ffff:')) {
    const mapped = cleaned.slice(7)
    if (mapped.includes('.'))
      return isPrivateIp(mapped)
  }

  const v4 = parseIpv4(cleaned)
  if (v4 !== null) {
    return (
      inIpv4Cidr(v4, '0.0.0.0', 8)
      || inIpv4Cidr(v4, '10.0.0.0', 8)
      || inIpv4Cidr(v4, '100.64.0.0', 10)
      || inIpv4Cidr(v4, '127.0.0.0', 8)
      || inIpv4Cidr(v4, '169.254.0.0', 16)
      || inIpv4Cidr(v4, '172.16.0.0', 12)
      || inIpv4Cidr(v4, '192.0.0.0', 24)
      || inIpv4Cidr(v4, '192.0.2.0', 24)
      || inIpv4Cidr(v4, '192.168.0.0', 16)
      || inIpv4Cidr(v4, '198.18.0.0', 15)
      || inIpv4Cidr(v4, '198.51.100.0', 24)
      || inIpv4Cidr(v4, '203.0.113.0', 24)
      || inIpv4Cidr(v4, '224.0.0.0', 4)
      || inIpv4Cidr(v4, '240.0.0.0', 4)
    )
  }

  if (isIP(cleaned) === 6) {
    if (cleaned === '::' || cleaned === '::1')
      return true
    const firstHextet = cleaned.split(':')[0] || ''
    const first = Number.parseInt(firstHextet || '0', 16)
    if (Number.isNaN(first))
      return true
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast), fec0::/10 (site-local)
    if ((first & 0xFE00) === 0xFC00)
      return true
    if ((first & 0xFFC0) === 0xFE80)
      return true
    if ((first & 0xFF00) === 0xFF00)
      return true
    if ((first & 0xFFC0) === 0xFEC0)
      return true
    return false
  }

  return true
}

export async function assertPublicHost(
  rawHost: string,
  options: { allowPrivate?: boolean, resolve?: (hostname: string) => Promise<string[]> } = {},
): Promise<string> {
  const allowPrivate = options.allowPrivate ?? allowPrivateTargets()
  const host = rawHost.trim().replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '')
  if (!host || host.startsWith('-') || host.length > 253)
    throw new Error('Invalid target host')

  const ipCandidate = host.split('%')[0]!
  if (isIP(ipCandidate)) {
    if (!allowPrivate && isPrivateIp(host))
      throw new Error('Target host points to a private or metadata address')
    return host
  }

  if (!VALID_HOSTNAME_RE.test(host))
    throw new Error('Invalid target host')

  if (allowPrivate)
    return host

  if (
    host === 'localhost'
    || host === 'metadata.google.internal'
    || !host.includes('.')
    || LOCAL_SUFFIXES.some(suffix => host.endsWith(suffix))
  ) {
    throw new Error('Target host points to a private or local address')
  }

  let addresses: string[]
  try {
    if (options.resolve) {
      addresses = await options.resolve(host)
    }
    else {
      const records = await lookup(host, { all: true, verbatim: true })
      addresses = records.map(r => r.address)
    }
  }
  catch {
    throw new Error(`Could not resolve host ${host}`)
  }
  if (!addresses.length)
    throw new Error(`Could not resolve host ${host}`)
  if (addresses.some(isPrivateIp))
    throw new Error('Target host resolves to a private or metadata address')

  return host
}

export async function assertPublicUrl(
  rawUrl: string,
  options: { allowPrivate?: boolean, resolve?: (hostname: string) => Promise<string[]> } = {},
): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    throw new Error('Invalid monitor URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new Error('Only http:// and https:// monitor URLs are supported')
  if (parsed.username || parsed.password)
    throw new Error('Monitor URLs must not embed credentials')

  await assertPublicHost(parsed.hostname, options)
  return parsed
}

async function fetchPublic(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  options: { allowPrivate?: boolean, resolve?: (hostname: string) => Promise<string[]> } = {},
): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(current, options)
    const res = await fetch(current, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location)
        return res
      if (hop === MAX_REDIRECTS)
        throw new Error(`Too many redirects (>${MAX_REDIRECTS})`)
      current = new URL(location, current).toString()
      // Drop sensitive headers on cross-origin redirect and switch POST->GET on 303.
      if (res.status === 303 && init.method && init.method !== 'GET' && init.method !== 'HEAD') {
        init = { ...init, method: 'GET', body: undefined }
      }
      continue
    }
    return res
  }
  throw new Error('Too many redirects')
}

export function parseConfig(raw: string | null): Record<string, unknown> {
  if (!raw)
    return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  }
  catch {
    return {}
  }
}

function configNumber(cfg: Record<string, unknown>, key: string, fallback = 0): number {
  const v = cfg[key]
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback
}

function applyLatencyThreshold(status: ProbeStatus, responseTimeMs: number | null, thresholdMs: number): ProbeStatus {
  if (status === 'up' && thresholdMs > 0 && typeof responseTimeMs === 'number' && responseTimeMs >= thresholdMs)
    return 'degraded'
  return status
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  }
  catch {
    return url
  }
}

/**
 * The request and healthy statuses a monitor's config describes. Mirrors
 * app/lib/httpRequest.ts so remote regions evaluate custom methods and
 * expected statuses identically to the primary.
 */
export function uptimeRequest(cfg: Record<string, unknown>): { method: string, headers: Record<string, string>, body?: string } {
  const raw = typeof cfg.method === 'string' ? cfg.method.trim().toUpperCase() : 'GET'
  const method = PROBE_METHODS.has(raw) ? raw : 'GET'
  const headers: Record<string, string> = {}
  if (cfg.headers && typeof cfg.headers === 'object' && !Array.isArray(cfg.headers)) {
    for (const [name, value] of Object.entries(cfg.headers as Record<string, unknown>)) {
      if (/^[!#$%&'*+.^\w`|~-]+$/.test(name) && (typeof value === 'string' || typeof value === 'number') && !/[\r\n]/.test(String(value)))
        headers[name] = String(value)
    }
  }
  if (method === 'GET' || method === 'HEAD' || cfg.body === undefined || cfg.body === null)
    return { method, headers }
  if (typeof cfg.body === 'string')
    return { method, headers, body: cfg.body }
  const namesContentType = Object.keys(headers).some(name => name.toLowerCase() === 'content-type')
  return { method, headers: namesContentType ? headers : { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(cfg.body) }
}

export function uptimeExpects(cfg: Record<string, unknown>, status: number): boolean {
  const raw = Array.isArray(cfg.expectedStatus) ? cfg.expectedStatus : cfg.expectedStatus === undefined ? [] : [cfg.expectedStatus]
  const codes = raw.map(code => typeof code === 'string' ? Number(code) : code)
    .filter((code): code is number => typeof code === 'number' && Number.isInteger(code) && code >= 100 && code <= 599)
  return codes.length ? codes.includes(status) : status >= 200 && status < 400
}

/** HTTP uptime & performance check - mirrors RunUptimeCheck. */
export async function checkUptime(monitor: ProbeMonitor, timeoutMs = 15_000): Promise<ProbeResult> {
  const startedAt = performance.now()
  let status: ProbeStatus = 'down'
  let statusCode: number | undefined
  let message = ''
  const cfg = parseConfig(monitor.config)
  try {
    const request = uptimeRequest(cfg)
    const res = await fetchPublic(monitor.url, request, timeoutMs)
    statusCode = res.status
    status = uptimeExpects(cfg, res.status) ? 'up' : 'down'
    message = status === 'up' ? 'OK' : `Unexpected status code ${res.status}`
  }
  catch (error) {
    status = 'down'
    message = error instanceof Error ? error.message : String(error)
  }
  const responseTimeMs = Math.round(performance.now() - startedAt)
  const thresholdMs = configNumber(cfg, 'latencyThresholdMs', 0)
  const finalStatus = applyLatencyThreshold(status, responseTimeMs, thresholdMs)
  if (finalStatus === 'degraded' && status === 'up')
    message = `Slow response: ${responseTimeMs}ms (threshold ${thresholdMs}ms)`

  return {
    monitor_id: monitor.id,
    status: finalStatus,
    response_time_ms: responseTimeMs,
    status_code: statusCode ?? 0,
    message,
    metadata: JSON.stringify({}),
    checked_at: new Date().toISOString(),
  }
}

interface NormalizedHealthCheck {
  name: string
  status: 'ok' | 'warning' | 'failed' | 'crashed' | 'skipped' | 'unknown'
  message: string
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw))
    return raw > 1e12 ? raw : raw * 1000
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw.trim())
    if (Number.isFinite(num))
      return num > 1e12 ? num : num * 1000
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed))
      return parsed
  }
  return null
}

function evaluateStructuredHealth(
  body: Record<string, unknown>,
  maxAgeSeconds: number,
  requiredChecks: string[],
): { status: ProbeStatus, message: string, checks: NormalizedHealthCheck[] } | null {
  let checks: NormalizedHealthCheck[] | null = null
  let finishedAtMs: number | null = null

  // 1. Spatie/Laravel + Oh Dear: { finishedAt, checkResults: [...] }
  if (Array.isArray(body.checkResults)) {
    finishedAtMs = parseTimestampMs(body.finishedAt)
    checks = body.checkResults.map((item: unknown) => {
      const c = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const rawStatus = String(c.status ?? '').toLowerCase()
      const status = (['ok', 'warning', 'failed', 'crashed', 'skipped'].includes(rawStatus)
        ? rawStatus
        : 'unknown') as NormalizedHealthCheck['status']
      return {
        name: String(c.label ?? c.name ?? 'check'),
        status,
        message: String(c.notificationMessage ?? c.shortSummary ?? ''),
      }
    })
  }
  // 2. Stacks /health: { status, timestamp, services: [...] }
  else if (Array.isArray(body.services)) {
    finishedAtMs = parseTimestampMs(body.timestamp)
    const map: Record<string, NormalizedHealthCheck['status']> = { healthy: 'ok', degraded: 'warning', critical: 'failed' }
    checks = body.services.map((item: unknown) => {
      const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const rawStatus = String(s.status ?? '').toLowerCase()
      return {
        name: String(s.name ?? 'service'),
        status: map[rawStatus] ?? 'unknown',
        message: String(s.message ?? s.latency ?? ''),
      }
    })
  }
  // 3. Mail health (direct or wrapped in { available, stale, report }):
  else if (
    (typeof body.available === 'boolean' && typeof body.stale === 'boolean')
    || (Array.isArray(body.checks) && (typeof body.schema === 'number' || typeof body.checked_at === 'number' || typeof body.checked_at === 'string'))
  ) {
    if (body.available === false)
      return { status: 'down', message: 'Mail health report unavailable', checks: [] }
    if (body.stale === true)
      return { status: 'down', message: 'Mail health report is stale', checks: [] }
    const report = (body.report && typeof body.report === 'object' && !Array.isArray(body.report))
      ? body.report as Record<string, unknown>
      : body
    if (Array.isArray(report.checks)) {
      finishedAtMs = parseTimestampMs(report.checked_at)
      checks = report.checks.map((item: unknown) => {
        const c = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        return {
          name: String(c.name ?? 'check'),
          status: c.ok === true ? 'ok' : 'failed',
          message: String(c.detail ?? c.message ?? ''),
        }
      })
    }
  }
  // 4. Stacks /api/health: { status, timestamp, checks: { db: { ok, ms } } }
  else if (body.checks && typeof body.checks === 'object' && !Array.isArray(body.checks)) {
    const entries = Object.entries(body.checks as Record<string, unknown>)
    const structured = entries.some(([, val]) => val && typeof val === 'object' && 'ok' in (val as Record<string, unknown>))
    if (structured) {
      finishedAtMs = parseTimestampMs(body.timestamp)
      checks = entries.map(([name, val]) => {
        const c = (val && typeof val === 'object' ? val : {}) as Record<string, unknown>
        return {
          name,
          status: c.ok === true ? 'ok' : 'failed',
          message: String(c.error ?? c.message ?? ''),
        }
      })
    }
  }

  if (!checks)
    return null

  const stale = finishedAtMs !== null && maxAgeSeconds > 0 && (Date.now() - finishedAtMs) > maxAgeSeconds * 1000
  if (stale)
    return { status: 'down', message: `Health report is stale (> ${maxAgeSeconds}s old)`, checks }

  const names = new Set(checks.map(c => c.name.toLowerCase()))
  const missing = requiredChecks.filter(req => !names.has(req.toLowerCase()))
  if (missing.length > 0)
    return { status: 'down', message: `Missing required health check(s): ${missing.join(', ')}`, checks }

  const failing = checks.filter(c => c.status === 'failed' || c.status === 'crashed' || c.status === 'unknown')
  if (failing.length > 0)
    return { status: 'down', message: failing.map(c => c.message ? `${c.name}: ${c.message}` : `${c.name} failed`).join('; '), checks }

  const warnings = checks.filter(c => c.status === 'warning')
  if (warnings.length > 0)
    return { status: 'degraded', message: warnings.map(c => c.message ? `${c.name}: ${c.message}` : `${c.name} warning`).join('; '), checks }

  return { status: 'up', message: `All ${checks.length} health checks passed`, checks }
}

/**
 * JSON health check - mirrors RunHealthCheck across Spatie/Laravel, Stacks,
 * mail-health, and plain `{ status }` contracts.
 */
export async function checkHealth(monitor: ProbeMonitor, timeoutMs = 15_000): Promise<ProbeResult> {
  const cfg = parseConfig(monitor.config) as {
    path?: string
    healthSecret?: string
    healthMaxAgeSeconds?: number
    healthRequiredChecks?: string[]
  }
  let url = monitor.url
  try {
    url = cfg.path ? new URL(cfg.path, monitor.url).toString() : monitor.url
  }
  catch {
    url = monitor.url
  }

  const startedAt = performance.now()
  let status: ProbeStatus = 'down'
  let statusCode: number | null = null
  let message = ''
  let metadata: Record<string, unknown> = {}

  try {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (typeof cfg.healthSecret === 'string' && cfg.healthSecret.trim())
      headers['oh-dear-health-check-secret'] = cfg.healthSecret.trim()

    const res = await fetchPublic(url, { method: 'GET', headers }, timeoutMs)
    statusCode = res.status
    const raw = await res.text().catch(() => '')
    let body: Record<string, unknown> | null = null
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        body = parsed as Record<string, unknown>
    }
    catch {
      body = null
    }

    const maxAge = configNumber(cfg as Record<string, unknown>, 'healthMaxAgeSeconds', DEFAULT_MAX_AGE_SECONDS)
    const required = Array.isArray(cfg.healthRequiredChecks)
      ? cfg.healthRequiredChecks.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : []

    const structured = body ? evaluateStructuredHealth(body, maxAge, required) : null
    if (structured) {
      metadata = { checks: structured.checks }
      if (!res.ok) {
        status = 'down'
        message = structured.status === 'down'
          ? `HTTP ${res.status}: ${structured.message}`
          : `Health endpoint returned ${res.status}`
      }
      else {
        status = structured.status
        message = structured.message
      }
    }
    else if (!res.ok || !body?.status) {
      status = 'down'
      message = `Health endpoint returned ${res.status}${body?.status ? '' : ' with no status field'}`
    }
    else if (body.status === 'ok' || body.status === 'healthy' || body.status === 'up') {
      status = 'up'
      message = 'Healthy'
      metadata = body.checks ? { checks: body.checks } : {}
    }
    else if (body.status === 'degraded' || body.status === 'warning') {
      status = 'degraded'
      message = 'Degraded'
      metadata = body.checks ? { checks: body.checks } : {}
    }
    else {
      status = 'down'
      message = `Reported status: ${String(body.status)}`
      metadata = body.checks ? { checks: body.checks } : {}
    }
  }
  catch (error) {
    status = 'down'
    message = error instanceof Error ? error.message : String(error)
  }

  const responseTimeMs = Math.round(performance.now() - startedAt)
  const thresholdMs = configNumber(cfg as Record<string, unknown>, 'latencyThresholdMs', 0)
  const finalStatus = applyLatencyThreshold(status, responseTimeMs, thresholdMs)
  if (finalStatus === 'degraded' && status === 'up')
    message = `Slow response: ${responseTimeMs}ms (threshold ${thresholdMs}ms)`

  return {
    monitor_id: monitor.id,
    status: finalStatus,
    response_time_ms: responseTimeMs,
    status_code: statusCode,
    message,
    metadata: JSON.stringify(metadata),
    checked_at: new Date().toISOString(),
  }
}

/** TCP connect check - mirrors RunTcpPortCheck (config.port, default 443). */
export async function checkTcpPort(monitor: ProbeMonitor, timeoutMs = 15_000): Promise<ProbeResult> {
  const cfg = parseConfig(monitor.config) as { port?: number }
  const port = typeof cfg.port === 'number' && Number.isInteger(cfg.port) && cfg.port >= 1 && cfg.port <= 65535
    ? cfg.port
    : 443
  const startedAt = performance.now()

  let host: string
  try {
    host = await assertPublicHost(hostOf(monitor.url))
  }
  catch (error) {
    return {
      monitor_id: monitor.id,
      status: 'down',
      response_time_ms: Math.round(performance.now() - startedAt),
      status_code: null,
      message: error instanceof Error ? error.message : String(error),
      metadata: JSON.stringify({ port }),
      checked_at: new Date().toISOString(),
    }
  }

  const open = await new Promise<boolean>((resolve) => {
    let settled = false
    const done = (ok: boolean, socket?: { end: () => void }) => {
      if (settled)
        return
      settled = true
      try {
        socket?.end()
      }
      catch {}
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    Bun.connect({
      hostname: host,
      port,
      socket: {
        open(socket) {
          clearTimeout(timer)
          done(true, socket)
        },
        error() {
          clearTimeout(timer)
          done(false)
        },
        connectError() {
          clearTimeout(timer)
          done(false)
        },
        data() {},
        close() {},
      },
    }).catch(() => {
      clearTimeout(timer)
      done(false)
    })
  })

  const responseTimeMs = Math.round(performance.now() - startedAt)
  const baseStatus: ProbeStatus = open ? 'up' : 'down'
  const thresholdMs = configNumber(cfg as Record<string, unknown>, 'latencyThresholdMs', 0)
  const finalStatus = applyLatencyThreshold(baseStatus, responseTimeMs, thresholdMs)
  const message = finalStatus === 'degraded'
    ? `Port ${port} open but slow: ${responseTimeMs}ms (threshold ${thresholdMs}ms)`
    : open
      ? `Port ${port} open`
      : `Port ${port} closed or unreachable`

  return {
    monitor_id: monitor.id,
    status: finalStatus,
    response_time_ms: responseTimeMs,
    status_code: null,
    message,
    metadata: JSON.stringify({ port }),
    checked_at: new Date().toISOString(),
  }
}

/** ICMP ping - mirrors RunPingCheck (host reachable). Uses the system ping. */
export async function checkPing(monitor: ProbeMonitor, timeoutMs = 15_000): Promise<ProbeResult> {
  const cfg = parseConfig(monitor.config)
  const startedAt = performance.now()

  let host: string
  try {
    host = await assertPublicHost(hostOf(monitor.url))
  }
  catch (error) {
    return {
      monitor_id: monitor.id,
      status: 'down',
      response_time_ms: Math.round(performance.now() - startedAt),
      status_code: null,
      message: error instanceof Error ? error.message : String(error),
      metadata: JSON.stringify({}),
      checked_at: new Date().toISOString(),
    }
  }

  // -c 1 one echo; Linux ping uses -w deadline (seconds), macOS uses -W (ms).
  // `--` prevents hostnames starting with `-` from being parsed as ping flags.
  const deadlineFlag = process.platform === 'darwin'
    ? ['-W', String(Math.max(1000, timeoutMs))]
    : ['-w', String(Math.max(1, Math.ceil(timeoutMs / 1000)))]
  const proc = Bun.spawn(['ping', '-c', '1', ...deadlineFlag, '--', host], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
  const code = await proc.exited
  const alive = code === 0
  const responseTimeMs = Math.round(performance.now() - startedAt)
  const baseStatus: ProbeStatus = alive ? 'up' : 'down'
  const thresholdMs = configNumber(cfg, 'latencyThresholdMs', 0)
  const finalStatus = applyLatencyThreshold(baseStatus, responseTimeMs, thresholdMs)
  const message = finalStatus === 'degraded'
    ? `Host reachable but slow: ${responseTimeMs}ms (threshold ${thresholdMs}ms)`
    : alive
      ? 'Host reachable'
      : 'Host unreachable'

  return {
    monitor_id: monitor.id,
    status: finalStatus,
    response_time_ms: responseTimeMs,
    status_code: null,
    message,
    metadata: JSON.stringify({}),
    checked_at: new Date().toISOString(),
  }
}

export async function runCheck(monitor: ProbeMonitor, timeoutMs = 15_000): Promise<ProbeResult | null> {
  switch (monitor.type) {
    case 'uptime':
    case 'performance':
      return checkUptime(monitor, timeoutMs)
    case 'health': {
      // Multi-route app manifests (from `buddy hq:sync`) stay owned by the primary's RunHealthCheck.
      const cfg = parseConfig(monitor.config)
      if (cfg.routeSuite && typeof cfg.routeSuite === 'object')
        return null
      return checkHealth(monitor, timeoutMs)
    }
    case 'tcp_port':
      return checkTcpPort(monitor, timeoutMs)
    case 'ping':
      return checkPing(monitor, timeoutMs)
    default:
      return null // not a region-sensitive type; the primary owns it
  }
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  const step = Math.max(1, size)
  for (let i = 0; i < items.length; i += step)
    chunks.push(items.slice(i, i + step))
  return chunks
}

export async function runProbeCycle(options: {
  primaryUrl: string
  token: string
  region: string
  timeoutMs?: number
  concurrency?: number
}): Promise<{ total: number, up: number, batches: number }> {
  const primaryUrl = options.primaryUrl.replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? 15_000
  const concurrency = Math.max(1, options.concurrency ?? 20)

  const listUrl = `${primaryUrl}/api/regions/${encodeURIComponent(options.token)}/monitors`
  const res = await fetch(listUrl, { signal: AbortSignal.timeout(timeoutMs) }).catch((e) => {
    console.error(`[region-probe] cannot reach primary: ${e}`)
    return null
  })
  if (!res || !res.ok) {
    throw new Error(`monitor list failed: ${res ? res.status : 'no response'}`)
  }

  const body = await res.json() as { success: boolean, monitors: ProbeMonitor[] }
  const monitors = body.monitors || []
  console.error(`[region-probe] ${options.region}: probing ${monitors.length} monitor(s)`)

  const results: ProbeResult[] = []
  for (let i = 0; i < monitors.length; i += concurrency) {
    const batch = monitors.slice(i, i + concurrency)
    const settled = await Promise.all(batch.map(m => runCheck(m, timeoutMs)))
    for (const r of settled) {
      if (r)
        results.push(r)
    }
  }

  if (results.length === 0) {
    console.error('[region-probe] no region-sensitive monitors to report')
    return { total: 0, up: 0, batches: 0 }
  }

  const postUrl = `${primaryUrl}/api/regions/${encodeURIComponent(options.token)}/results`
  const batches = chunkArray(results, INGEST_BATCH_SIZE)
  for (const batch of batches) {
    const post = await fetch(postUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: options.region, results: batch }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((e) => {
      console.error(`[region-probe] result POST failed: ${e}`)
      return null
    })
    if (!post || !post.ok) {
      const errText = post ? await post.text().catch(() => '') : ''
      throw new Error(`ingest rejected: ${post ? post.status : 'no response'} ${errText}`.trim())
    }
    const summary = await post.json().catch(() => ({}))
    const upInBatch = batch.filter(r => r.status === 'up').length
    console.error(`[region-probe] reported ${batch.length} result(s) (${upInBatch} up) - ingest: ${JSON.stringify(summary)}`)
  }

  return {
    total: results.length,
    up: results.filter(r => r.status === 'up').length,
    batches: batches.length,
  }
}

if (import.meta.main) {
  const primaryUrl = (process.env.PRIMARY_URL || '').replace(/\/+$/, '')
  const token = process.env.REGIONAL_INGEST_TOKEN || ''
  const region = process.env.WORKER_REGION || 'us-east'
  const timeoutMs = Number(process.env.PROBE_TIMEOUT_MS) || 15_000

  if (!primaryUrl || !token) {
    console.error('[region-probe] PRIMARY_URL and REGIONAL_INGEST_TOKEN are required')
    process.exit(2)
  }

  runProbeCycle({ primaryUrl, token, region, timeoutMs }).catch((e) => {
    console.error(`[region-probe] fatal: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  })
}

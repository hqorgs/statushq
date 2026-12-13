import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import process from 'node:process'
import {
  assertPublicOutboundUrl,
  fetchPublicUrl,
  isPrivateAddress,
  OutboundUrlError,
  outboundUrlProblem,
} from '@stacksjs/security'

export { isPrivateAddress, OutboundUrlError }

const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa']

/**
 * Self-hosted installs that deliberately monitor internal LAN/loopback services
 * can opt in via `ALLOW_PRIVATE_MONITOR_TARGETS=true`. Defaults to `false`
 * (fail-closed SSRF protection).
 */
export function allowPrivateMonitorTargets(): boolean {
  const raw = String(process.env.ALLOW_PRIVATE_MONITOR_TARGETS ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}

export function monitorUrlProblem(url: string, options: { allowHttp?: boolean, allowPrivate?: boolean } = {}) {
  return outboundUrlProblem(url, {
    allowHttp: options.allowHttp ?? true,
    allowPrivate: options.allowPrivate ?? allowPrivateMonitorTargets(),
  })
}

export async function assertPublicMonitorUrl(
  url: string,
  options: { allowHttp?: boolean, allowPrivate?: boolean, resolve?: (hostname: string) => Promise<string[]> } = {},
): Promise<URL> {
  return assertPublicOutboundUrl(url, {
    allowHttp: options.allowHttp ?? true,
    allowPrivate: options.allowPrivate ?? allowPrivateMonitorTargets(),
    resolve: options.resolve,
  })
}

export async function fetchPublicMonitorUrl(
  url: string,
  init: RequestInit = {},
  options: { allowHttp?: boolean, allowPrivate?: boolean, maxRedirects?: number, timeoutMs?: number, maxBytes?: number, resolve?: (hostname: string) => Promise<string[]> } = {},
): Promise<Response> {
  return fetchPublicUrl(url, init, {
    allowHttp: options.allowHttp ?? true,
    allowPrivate: options.allowPrivate ?? allowPrivateMonitorTargets(),
    maxRedirects: options.maxRedirects ?? 5,
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: options.maxBytes ?? 2 * 1024 * 1024,
    resolve: options.resolve,
  })
}

/**
 * Validate a bare host (for ping, TCP port, TLS, and port-scan monitors):
 * blocks leading-hyphen flag injection, malformed hostnames, private/reserved
 * IP literals, local suffixes, and DNS answers resolving to private IPs.
 */
export async function assertPublicMonitorHost(
  rawHost: string,
  options: { allowPrivate?: boolean, resolve?: (hostname: string) => Promise<string[]> } = {},
): Promise<{ host: string, addresses: string[] }> {
  const allowPrivate = options.allowPrivate ?? allowPrivateMonitorTargets()
  const trimmed = rawHost.trim()
  if (!trimmed)
    throw new OutboundUrlError('Not a valid host', 'invalid')
  const host = trimmed.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '')
  if (!host || host.startsWith('-') || host.length > 253)
    throw new OutboundUrlError('Not a valid host', 'invalid')

  const ipCandidate = host.split('%')[0]!
  if (isIP(ipCandidate)) {
    if (!allowPrivate && isPrivateAddress(host))
      throw new OutboundUrlError('The host points at a private or local address', 'private')
    return { host, addresses: [host] }
  }

  if (!VALID_HOSTNAME_RE.test(host))
    throw new OutboundUrlError('Not a valid host', 'invalid')

  if (allowPrivate)
    return { host, addresses: [] }

  if (host === 'localhost' || !host.includes('.') || LOCAL_SUFFIXES.some(suffix => host.endsWith(suffix)))
    throw new OutboundUrlError('The host points at a private or local address', 'private')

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
    throw new OutboundUrlError(`Could not resolve ${host}`, 'unresolvable')
  }
  if (!addresses.length)
    throw new OutboundUrlError(`Could not resolve ${host}`, 'unresolvable')
  if (addresses.some(isPrivateAddress))
    throw new OutboundUrlError('The host points at a private or local address', 'private')

  return { host, addresses }
}

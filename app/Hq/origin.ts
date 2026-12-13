import { appOrigin } from './service'

/**
 * Is this request's `Origin` one of ours?
 *
 * A guard for a cookie-authenticated POST whose effect is worth forging: a
 * browser attaches `Origin` to every cross-site POST, so refusing the ones
 * that are not ours stops a third-party page driving the endpoint with the
 * visitor's session. A request with no `Origin` at all is let through, because
 * that is what a server to server call and curl look like, and the endpoint
 * behind this still requires a session.
 *
 * Compared against configuration and not the Host header: behind the proxy the
 * app sees the upstream's host, never the public one. `www.` is accepted
 * alongside the bare host, since an `Origin` can carry either form.
 */
export function sameOrigin(headers: { get?: (name: string) => string | null } | undefined, configured: string = appOrigin()): boolean {
  const fetchSite = headers?.get?.('sec-fetch-site')?.toLowerCase()
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')
    return false

  const origin = headers?.get?.('origin')
  const candidate = origin || headers?.get?.('referer')
  if (!candidate)
    return true

  let candidateUrl: URL
  let configuredUrl: URL
  try {
    candidateUrl = new URL(candidate)
    configuredUrl = new URL(configured)
  }
  catch {
    return false
  }
  if (candidateUrl.protocol !== configuredUrl.protocol)
    return false
  const bare = configuredUrl.host.startsWith('www.') ? configuredUrl.host.slice(4) : configuredUrl.host
  return candidateUrl.host === bare || candidateUrl.host === `www.${bare}`
}

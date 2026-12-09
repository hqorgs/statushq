import { connectReturn } from '@stacksjs/hq/connect-return'

/**
 * Single sign-on and the way back to the `buddy hq:connect` approve page.
 *
 * The approve-page return itself is the framework's (`@stacksjs/hq/connect-
 * return`): it honours `next` only when it is exactly this site's approve page
 * with a well-formed code, because a sign-in page that redirects wherever its
 * query string says is a phishing tool with the site's own name on it. These
 * two carry that return through this app's own single sign-on flow
 * (SsoRedirectAction and SsoCallbackAction), which the framework has no
 * equivalent of. Server-side only: the pages call them from server scripts.
 */

/**
 * A single sign-on link that comes back to the approve page afterwards.
 *
 * Signing in with a provider leaves the site and returns through the callback,
 * which used to land on the dashboard whatever the sign-in page had been asked.
 * The return rides in the signed flow cookie, and is checked again when read.
 */
export function withSsoReturn(provider: unknown, next: unknown): string {
  const path = connectReturn(next)
  const start = `/api/auth/sso/${encodeURIComponent(String(provider ?? ''))}`
  return path ? `${start}?next=${encodeURIComponent(path)}` : start
}

/** The sign-in page for a failed single sign-on, still knowing where to return. */
export function ssoFailureHref(reason: string, next: unknown): string {
  const path = connectReturn(next)
  const page = `/login?error=${encodeURIComponent(reason)}`
  return path ? `${page}&next=${encodeURIComponent(path)}` : page
}

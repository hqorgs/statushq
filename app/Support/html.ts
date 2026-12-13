import process from 'node:process'
import { config } from '@stacksjs/config'

/** Escape HTML special characters before interpolating user/external strings into HTML emails or fragments. */
export function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Build an absolute base origin (scheme + host, no trailing slash) for outbound email links. */
export function publicOrigin(customDomain?: string | null): string {
  const domain = String(customDomain ?? '').trim()
  if (domain && !domain.includes('/') && !domain.includes(' '))
    return `https://${domain}`

  const configured = String(config.app?.url || process.env.APP_URL || '').trim()
  if (configured) {
    const withScheme = /^https?:\/\//i.test(configured) ? configured : `https://${configured}`
    return withScheme.replace(/\/+$/, '')
  }
  return `http://localhost:${process.env.PORT || '3000'}`
}

export function statusPageUnsubscribeUrl(
  slug: string,
  token: string,
  customDomain?: string | null,
): string {
  const origin = publicOrigin(customDomain)
  return `${origin}/status/${encodeURIComponent(slug)}/unsubscribe/${encodeURIComponent(token)}`
}

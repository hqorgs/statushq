import { defineValidator } from '@stacksjs/validation'

/**
 * An email address someone gave us to write to: a team invite, a status page
 * subscription, a report recipient.
 *
 * The address is trimmed and lowercased first, so the same inbox is never
 * stored twice under different spellings. The check is the loose
 * `name@host.tld` shape the actions used inline, kept as it was so no address
 * that was accepted before is refused now.
 */
export const CONTACT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function normalizeContactEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function isContactEmail(value: string): boolean {
  return CONTACT_EMAIL_PATTERN.test(value)
}

export default defineValidator<string>({
  name: 'ContactEmail',
  message: 'Enter a valid email address.',
  runWhenEmpty: true,
  transform: value => normalizeContactEmail(value),
  validate: value => isContactEmail(value) || 'Enter a valid email address.',
})

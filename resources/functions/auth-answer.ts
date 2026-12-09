/**
 * The sentence to show when a sign-in or sign-up request was refused.
 *
 * The framework's auth actions answer a refusal in two shapes. One the action
 * decided (`{ message }`: a wrong password, a spent two-factor challenge). One
 * its validation decided before the action ran, where the top-level message
 * says nothing a person can act on ("Validation failed") and the useful
 * sentence is the first one under `errors`.
 *
 * Kept free of imports so a page's client script can use it.
 */
export interface AuthAnswer {
  message?: string
  error?: string
  errors?: Record<string, string[] | string | undefined>
}

export function answerMessage(answer: AuthAnswer | null | undefined, fallback: string): string {
  for (const messages of Object.values(answer?.errors ?? {})) {
    const first = Array.isArray(messages) ? messages[0] : messages
    if (typeof first === 'string' && first.trim() !== '')
      return first
  }

  for (const candidate of [answer?.message, answer?.error]) {
    if (typeof candidate === 'string' && candidate.trim() !== '' && candidate !== 'Validation failed')
      return candidate
  }

  return fallback
}

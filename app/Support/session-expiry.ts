const WEEK_MINUTES = 7 * 24 * 60
const MONTH_MINUTES = 30 * 24 * 60

/**
 * Session length for a fresh login, in minutes, from the login form's
 * "remember me" checkbox: 7 days by default, 30 days when checked.
 */
export function sessionExpiryMinutes(remember: unknown): number {
  const on = remember === true
    || ['1', 'true', 'on', 'yes'].includes(String(remember ?? '').toLowerCase())
  return on ? MONTH_MINUTES : WEEK_MINUTES
}

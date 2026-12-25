import { defineValidator } from '@stacksjs/validation'
import { isContactEmail } from './ContactEmail'

/** The most addresses one team's uptime report is sent to. */
export const MAX_REPORT_RECIPIENTS = 10

/**
 * A comma-separated list of report addresses, as the team settings form posts
 * it. Entries are trimmed and blanks dropped, but each address keeps the case
 * it was typed in: the stored list is shown back to the team as written.
 */
export function splitReportRecipients(value: unknown): string[] {
  if (Array.isArray(value))
    return value.flatMap(entry => splitReportRecipients(entry))
  if (typeof value !== 'string')
    return []
  return value.split(',').map(entry => entry.trim()).filter(entry => entry.length > 0)
}

export default defineValidator<string[]>({
  name: 'ReportRecipients',
  message: `List up to ${MAX_REPORT_RECIPIENTS} valid email addresses, separated by commas.`,
  runWhenEmpty: true,
  transform: value => splitReportRecipients(value),
  validate(recipients) {
    if (recipients.length > MAX_REPORT_RECIPIENTS)
      return `List up to ${MAX_REPORT_RECIPIENTS} email addresses.`
    const invalid = recipients.find(entry => !isContactEmail(entry))
    return invalid === undefined || `'${invalid}' is not a valid email address.`
  },
})

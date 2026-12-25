import { defineValidator } from '@stacksjs/validation'

/** How often a team's uptime report goes out. 'none' turns the report off. */
export const REPORT_FREQUENCIES = ['none', 'weekly', 'monthly'] as const
export type ReportFrequencyName = typeof REPORT_FREQUENCIES[number]

export function normalizeReportFrequency(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function isReportFrequency(value: string): value is ReportFrequencyName {
  return (REPORT_FREQUENCIES as readonly string[]).includes(value)
}

export default defineValidator<string>({
  name: 'ReportFrequency',
  message: 'Choose none, weekly or monthly.',
  runWhenEmpty: true,
  transform: value => normalizeReportFrequency(value),
  validate: value => isReportFrequency(value) || 'Choose none, weekly or monthly.',
})

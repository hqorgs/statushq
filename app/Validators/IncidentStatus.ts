import { defineValidator } from '@stacksjs/validation'

/**
 * The lifecycle every incident, status report and update moves through. The
 * models' own schema.enum rules list the same four; this is the request side.
 * Matching is exact, as the forms post these values verbatim.
 */
export const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'] as const
export type IncidentStatusName = typeof INCIDENT_STATUSES[number]

export function isIncidentStatus(value: unknown): value is IncidentStatusName {
  return (INCIDENT_STATUSES as readonly unknown[]).includes(value)
}

export default defineValidator<string>({
  name: 'IncidentStatus',
  message: 'Choose investigating, identified, monitoring or resolved.',
  // A blank status is a bad status, not a missing one: callers supply the
  // 'investigating' default themselves before checking.
  runWhenEmpty: true,
  transform: value => String(value ?? ''),
  validate: value => isIncidentStatus(value) || 'Choose investigating, identified, monitoring or resolved.',
})

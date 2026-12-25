import { Action } from '@stacksjs/actions'
import { resolveAuthenticatedMembership } from '@stacksjs/auth'
import { response } from '@stacksjs/router'
import Team from '../../../storage/framework/defaults/app/Models/Team'
import { checkInput } from '../../Support/actionInput'

// The frequency and the recipient list (at most 10, each a loose
// local@domain.tld shape, kept in the case typed) are checked by the
// ReportFrequency and ReportRecipients validators in app/Validators.

/**
 * `POST /team-forms/{id}/report-settings` updates the team's periodic
 * uptime report settings (report_frequency + report_recipients, see
 * migration 0000000195 and app/Jobs/SendUptimeReports.ts) from the
 * dashboard's native HTML form on /dashboard/settings/team. Same
 * plain-POST, redirect-back convention as its siblings
 * (DashboardInviteTeamMemberAction / DashboardRemoveTeamMemberAction).
 *
 * Auth: resolveAuthenticatedMembership (from @stacksjs/auth) gives the
 * credential-derived team AND the requester's role, because unlike
 * invites, report settings are restricted to active owner/admin
 * members. Never trusts a client-supplied field.
 */
export default new Action({
  name: 'DashboardUpdateReportSettingsAction',
  description: 'Update a team\'s uptime report settings from a dashboard form',

  async handle(request) {
    const membership = await resolveAuthenticatedMembership(request)
    if (!membership)
      return response.unauthorized('Authentication required')

    const authTeamId = membership.teamId

    // Same route-param parity check as DashboardInviteTeamMemberAction:
    // the {id} param is never trusted as the team to write to, only
    // compared against the team derived from the requester's credential.
    const requestedTeamId = Number(request.get('id'))
    if (requestedTeamId && requestedTeamId !== authTeamId)
      return response.forbidden('You do not have access to this team')

    // Only owners and admins may change report settings.
    if (membership.role !== 'owner' && membership.role !== 'admin')
      return response.forbidden('Only team owners and admins can change report settings')

    const input = await checkInput<{ report_frequency: string, report_recipients: string[] }>(
      {
        report_frequency: request.get('report_frequency') ?? 'none',
        report_recipients: request.get('report_recipients') ?? '',
      },
      { report_frequency: 'ReportFrequency', report_recipients: 'ReportRecipients' },
    )
    if (!input.ok) {
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/team?team_id=${authTeamId}&error=invalid_report_settings` } })
    }
    const { report_frequency: frequency, report_recipients: recipients } = input.value

    await Team.forceUpdate(authTeamId, {
      report_frequency: frequency,
      report_recipients: recipients.length > 0 ? recipients.join(', ') : null,
    } as never)

    return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/team?team_id=${authTeamId}&saved=1` } })
  },
})

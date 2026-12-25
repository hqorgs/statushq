import { Action } from '@stacksjs/actions'
import StatusReport from '../../Models/StatusReport'
import { requireTeamId } from '../../lib/teamGuard'
import { checkInput } from '../../Support/actionInput'
import type { IncidentStatusName } from '../../Validators/IncidentStatus'

/**
 * `POST /status-report-forms/create` — create a manual status-page
 * announcement (stacksjs/status#1 Phase 12 follow-up: the dashboard
 * authoring surface for status reports, which previously had no UI at all
 * — a report + its monitor pivots could only be created by curling the
 * API). team_id is derived from the requester's own session, never a form
 * field. Redirects to the report's detail page to attach monitors and
 * post the first update.
 */
export default new Action({
  name: 'DashboardCreateStatusReportAction',
  description: 'Create a status report from a dashboard form',

  async handle(request) {
    const authTeamId = await requireTeamId(request)
    if (authTeamId instanceof Response)
      return authTeamId

    const title = String(request.get('title') ?? '').trim()
    const body = String(request.get('body') ?? '').trim()
    const checked = await checkInput<{ status: IncidentStatusName }>({ status: request.get('status') ?? 'investigating' }, { status: 'IncidentStatus' })

    if (!title)
      return new Response(null, { status: 302, headers: { Location: '/dashboard/status-reports?error=title' } })
    if (!checked.ok)
      return new Response(null, { status: 302, headers: { Location: '/dashboard/status-reports?error=status' } })
    const { status } = checked.value

    const report = await StatusReport.create({
      teamId: authTeamId,
      title,
      body: body || undefined,
      status,
      startedAt: new Date().toISOString(),
      resolvedAt: status === 'resolved' ? new Date().toISOString() : undefined,
    })

    return new Response(null, { status: 302, headers: { Location: `/dashboard/status-reports/${report.id}` } })
  },
})

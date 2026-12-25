import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import StatusReport from '../../Models/StatusReport'
import StatusReportUpdate from '../../Models/StatusReportUpdate'
import { requireTeamId } from '../../lib/teamGuard'
import { checkInput } from '../../Support/actionInput'
import type { IncidentStatusName } from '../../Validators/IncidentStatus'

export default new Action({
  name: 'CreateStatusReportUpdateAction',
  description: 'Post a status report update, notifying status page subscribers',

  async handle(request) {
    const authTeamId = await requireTeamId(request)
    if (authTeamId instanceof Response)
      return authTeamId

    const statusReportId = Number(request.get('status_report_id'))
    const message = String(request.get('message') ?? '').trim()
    const rawStatus = request.get('status') ?? 'investigating'

    if (!statusReportId)
      return response.json({ error: 'status_report_id is required' }, { status: 422 })
    if (!message)
      return response.json({ error: 'message is required' }, { status: 422 })
    const checked = await checkInput<{ status: IncidentStatusName }>(
      { status: rawStatus },
      { status: { validator: 'IncidentStatus', message: `invalid status '${String(rawStatus)}'` } },
    )
    if (!checked.ok)
      return response.json({ error: checked.message }, { status: 422 })
    const { status } = checked.value

    const report = await StatusReport.where('id', statusReportId).where('team_id', authTeamId).first()
    if (!report)
      return response.json({ error: `status report ${statusReportId} not found` }, { status: 404 })

    const update = await StatusReportUpdate.create({
      status_report_id: report.id,
      message,
      status,
      postedAt: request.get('posted_at') || new Date().toISOString(),
    })

    return response.json(update, { status: 201 })
  },
})

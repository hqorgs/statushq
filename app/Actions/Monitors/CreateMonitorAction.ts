import { PAYMENT_REQUIRED } from '../../lib/http'
import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import { limitReachedMessage, planForTeam } from '../../../config/plans'
import { generateSecretToken } from '../../lib/modelOwnership'
import type { MonitorType } from '../../lib/monitorForm'
import { heartbeatAttributesFor, isMonitorType } from '../../lib/monitorForm'
import HeartbeatMonitor from '../../Models/HeartbeatMonitor'
import Monitor from '../../Models/Monitor'
import { requireTeamId } from '../../lib/teamGuard'
import { checkInput } from '../../Support/actionInput'

export default new Action({
  name: 'CreateMonitorAction',
  description: 'Create a monitor, enforcing the team\'s plan limit',

  async handle(request) {
    // Derive the owning team from the caller's credentials, never from the
    // request body: trusting a client-supplied team_id let an unauthenticated
    // or cross-team caller create monitors under (and burn the quota of) any
    // team (IDOR). A body team_id, if sent, must match the authenticated team.
    const authTeamId = await requireTeamId(request)
    if (authTeamId instanceof Response)
      return authTeamId

    const requestedTeamId = request.get('team_id') != null ? Number(request.get('team_id')) : authTeamId
    if (requestedTeamId !== authTeamId)
      return response.forbidden('You do not have access to this team')

    const teamId = authTeamId

    const existingCount = (await Monitor.where('team_id', teamId).get()).length
    const { plan, limits } = await planForTeam(teamId)

    if (existingCount >= limits.monitors) {
      return response.json(
        { error: limitReachedMessage('monitors', limits.monitors, plan) },
        { status: PAYMENT_REQUIRED },
      )
    }

    const interval = await checkInput<{ check_interval_seconds: number }>(
      { check_interval_seconds: request.get('check_interval_seconds') ?? 60 },
      { check_interval_seconds: { validator: 'positive-integer', message: 'check_interval_seconds must be a positive integer' } },
    )
    if (!interval.ok)
      return response.json({ error: interval.message }, { status: 422 })
    const checkIntervalSeconds = interval.value.check_interval_seconds
    if (checkIntervalSeconds < limits.checkIntervalFloorSeconds) {
      return response.json(
        { error: `Check interval must be at least ${limits.checkIntervalFloorSeconds}s on the ${plan} plan. Upgrade to check more frequently.` },
        { status: PAYMENT_REQUIRED },
      )
    }

    // Not narrowed here: Monitor.create's own validation rejects an unknown type.
    const type = request.get('type') as MonitorType | undefined

    // 422 rather than ignoring it. This field used to mint an agent
    // credential; a caller still sending it is asking for something that no
    // longer happens, and a quiet 201 would leave them waiting for pushes.
    const sentReportsMetrics = request.get('reports_metrics')
    if (sentReportsMetrics !== undefined && sentReportsMetrics !== null) {
      return response.json(
        { error: 'reports_metrics has moved: create a server with POST /api/servers and pass server_id' },
        { status: 422 },
      )
    }

    // The box this monitor reports for, checked against the caller's team.
    let serverId: number | null = null
    const rawServerId = String(request.get('server_id') ?? '').trim()
    if (rawServerId !== '') {
      const server = await checkInput<{ server_id: number }>({ server_id: rawServerId }, { server_id: `TeamServer:${teamId}` })
      if (!server.ok)
        return response.json({ error: server.message }, { status: 422 })
      serverId = server.value.server_id
    }

    const monitor = await Monitor.create({
      teamId: teamId,
      name: request.get('name'),
      url: request.get('url'),
      type,
      enabled: request.get('enabled') ?? true,
      checkIntervalSeconds: checkIntervalSeconds,
      config: request.get('config'),
      server_id: serverId,
      status: 'unknown',
    })

    // A 'cron' monitor is inert without its heartbeat row: DispatchDueChecks
    // has no cron entry and CheckOverdueHeartbeats iterates HeartbeatMonitor,
    // so one created without it silently never alerts. Same pairing the
    // dashboard form does, via the same shared defaults.
    const heartbeat = isMonitorType(type) ? heartbeatAttributesFor(type, {
      expected_interval_seconds: request.get('expected_interval_seconds'),
      grace_seconds: request.get('grace_seconds'),
      cron_expression: request.get('cron_expression'),
    }) : null
    if (heartbeat) {
      await HeartbeatMonitor.create({
        monitor_id: monitor.id,
        pingToken: generateSecretToken(),
        expectedIntervalSeconds: heartbeat.expected_interval_seconds,
        graceSeconds: heartbeat.grace_seconds,
        cronExpression: heartbeat.cron_expression,
      })
    }

    return response.json(monitor, { status: 201 })
  },
})

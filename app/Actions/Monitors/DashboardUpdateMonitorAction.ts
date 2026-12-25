import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import { generateSecretToken } from '../../lib/modelOwnership'
import { planForTeam } from '../../../config/plans'
import { parseMonitorForm } from '../../lib/monitorForm'
import HeartbeatMonitor from '../../Models/HeartbeatMonitor'
import Monitor from '../../Models/Monitor'
import { requireTeamId } from '../../lib/teamGuard'
import { checkInput } from '../../Support/actionInput'

/**
 * Edit a monitor from the dashboard form. Same validation as create; the
 * monitor is fetched team-scoped so a guessed id from another team 403s
 * rather than being patched.
 */
export default new Action({
  name: 'DashboardUpdateMonitorAction',
  description: 'Update a monitor from the dashboard form',

  async handle(request) {
    const authTeamId = await requireTeamId(request)
    if (authTeamId instanceof Response)
      return authTeamId

    const target = await checkInput<{ monitorId: number }>(
      { monitorId: request.get('monitorId') },
      { monitorId: { validator: 'PositiveId', message: 'A monitor id is required' } },
    )
    if (!target.ok)
      return response.json({ error: target.message }, { status: 422 })
    const { monitorId } = target.value

    const monitor = await Monitor.where('id', monitorId).where('team_id', authTeamId).first()
    if (!monitor)
      return response.forbidden('You do not have access to this monitor')

    const back = (query: string) => new Response(null, { status: 302, headers: { Location: `/dashboard/monitors/${monitorId}${query}` } })

    const parsed = parseMonitorForm({
      name: request.get('name'),
      url: request.get('url'),
      type: request.get('type'),
      enabled: request.get('enabled'),
      check_interval_seconds: request.get('check_interval_seconds'),
      port: request.get('port'),
      path: request.get('path'),
      // Both forms have rendered these two since the health type shipped and
      // neither action read them, so buildMonitorConfig always saw undefined
      // and dropped them: the health endpoint secret could not be set from
      // the UI at all, at any monitor type. The field accepted input, saved
      // without complaint, and came back empty. Everything either side of
      // this line was already in place — monitorForm.ts builds the config
      // keys, RunHealthCheck sends the oh-dear-health-check-secret header.
      health_secret: request.get('health_secret'),
      health_max_age_seconds: request.get('health_max_age_seconds'),
      ping_count: request.get('ping_count'),
      packet_loss_threshold_percent: request.get('packet_loss_threshold_percent'),
      latency_threshold_ms: request.get('latency_threshold_ms'),
      request_method: request.get('request_method'),
      request_headers: request.get('request_headers'),
      request_body: request.get('request_body'),
      expected_status: request.get('expected_status'),
      full_scan: request.get('full_scan'),
      expected_ports: request.get('expected_ports'),
      alert_on_fingerprint_change: request.get('alert_on_fingerprint_change'),
      origin_ip: request.get('origin_ip'),
      lighthouse_device: request.get('lighthouse_device'),
      expected_interval_seconds: request.get('expected_interval_seconds'),
      grace_seconds: request.get('grace_seconds'),
      cron_expression: request.get('cron_expression'),
    })

    // Team-checked rather than trusted, for the same reason as the create.
    let serverId: number | null = null
    const rawServerId = String(request.get('server_id') ?? '').trim()
    if (rawServerId !== '') {
      const server = await checkInput<{ server_id: number }>({ server_id: rawServerId }, { server_id: `TeamServer:${authTeamId}` })
      if (!server.ok)
        return back('?error=server_not_found')
      serverId = server.value.server_id
    }

    if (parsed.error)
      return back(`?error=${parsed.error}`)

    // The interval floor is a plan gate on edit too, otherwise a free-plan
    // team could create at the floor and then edit down to 10s.
    const { limits } = await planForTeam(authTeamId)
    if (parsed.values.check_interval_seconds < limits.checkIntervalFloorSeconds)
      return back(`?error=plan_interval&floor=${limits.checkIntervalFloorSeconds}`)

    // Preserve unmanaged config keys (e.g. routeSuite, healthRequiredChecks,
    // maxBackoffMultiplier, metrics thresholds) that the dashboard form does not edit.
    const FORM_MANAGED_CONFIG_KEYS = new Set([
      'port', 'path', 'healthSecret', 'healthMaxAgeSeconds',
      'pingCount', 'packetLossThresholdPercent', 'fullScan', 'expectedPorts',
      'alertOnFingerprintChange', 'origin_ip', 'device',
      'method', 'headers', 'body', 'expectedStatus', 'latencyThresholdMs',
    ])
    let mergedConfig = parsed.values.config
    try {
      const existingCfg = monitor.config ? JSON.parse(monitor.config) : {}
      const nextCfg = JSON.parse(parsed.values.config)
      if (existingCfg && typeof existingCfg === 'object' && !Array.isArray(existingCfg)) {
        for (const [k, v] of Object.entries(existingCfg)) {
          if (!FORM_MANAGED_CONFIG_KEYS.has(k) && !(k in nextCfg))
            nextCfg[k] = v
        }
        mergedConfig = JSON.stringify(nextCfg)
      }
    }
    catch {}

    await monitor.update({
      name: parsed.values.name,
      url: parsed.values.url,
      type: parsed.values.type,
      enabled: parsed.values.enabled,
      check_interval_seconds: parsed.values.check_interval_seconds,
      config: mergedConfig,
      // Never touches an existing monitors.metrics_token in either direction.
      // It never cleared one, and it no longer sets one.
      server_id: serverId,
    })

    // Keep the heartbeat row in step with the monitor's type: switching TO
    // cron needs one (without it the monitor can never alert), switching AWAY
    // from cron removes any stale heartbeat row so CheckOverdueHeartbeats won't
    // keep alerting on an orphaned row, and an existing one is updated in place
    // so its ping token survives the edit.
    if (parsed.values.type === 'cron' && parsed.heartbeat) {
      const existing = await HeartbeatMonitor.where('monitor_id', monitorId).first()
      if (existing) {
        await existing.update({
          expected_interval_seconds: parsed.heartbeat.expected_interval_seconds,
          grace_seconds: parsed.heartbeat.grace_seconds,
          cron_expression: parsed.heartbeat.cron_expression,
        })
      }
      else {
        await HeartbeatMonitor.create({
          monitor_id: monitorId,
          pingToken: generateSecretToken(),
          expectedIntervalSeconds: parsed.heartbeat.expected_interval_seconds,
          graceSeconds: parsed.heartbeat.grace_seconds,
          cronExpression: parsed.heartbeat.cron_expression,
        })
      }
    }
    else {
      const staleHeartbeats = await HeartbeatMonitor.where('monitor_id', monitorId).get()
      for (const hb of staleHeartbeats)
        await hb.delete()
    }

    return back('?saved=1')
  },
})

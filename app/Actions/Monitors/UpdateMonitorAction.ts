import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import { planForTeam } from '../../../config/plans'
import { PAYMENT_REQUIRED } from '../../lib/http'
import { requireTeamId } from '../../lib/teamGuard'
import Monitor from '../../Models/Monitor'
import { checkInput } from '../../Support/actionInput'

/**
 * Overrides the auto-CRUD `PUT/PATCH /api/monitors/{id}` route so callers
 * cannot bypass plan `checkIntervalFloorSeconds`, bind another team's
 * `server_id`, or tamper with internal `status`/`consecutive_failures`/`last_checked_at`.
 */
export default new Action({
  name: 'UpdateMonitorAction',
  description: 'Update a monitor while enforcing team ownership and plan interval floor',

  async handle(request) {
    const authTeamId = await requireTeamId(request)
    if (authTeamId instanceof Response)
      return authTeamId

    const target = await checkInput<{ id: number }>(
      { id: request.get('id') },
      { id: { validator: 'PositiveId', message: 'Invalid monitor id' } },
    )
    if (!target.ok)
      return response.json({ error: target.message }, { status: 400 })
    const { id } = target.value

    const monitor = await Monitor.where('id', id).where('team_id', authTeamId).first()
    if (!monitor)
      return response.json({ error: 'Monitor not found' }, { status: 404 })

    const updates: Record<string, unknown> = {}

    const name = request.get('name')
    if (name !== undefined && name !== null) {
      const trimmed = String(name).trim()
      if (!trimmed)
        return response.json({ error: 'name cannot be empty' }, { status: 422 })
      updates.name = trimmed
    }

    const url = request.get('url')
    if (url !== undefined && url !== null) {
      const trimmed = String(url).trim()
      if (!trimmed)
        return response.json({ error: 'url cannot be empty' }, { status: 422 })
      updates.url = trimmed
    }

    const enabled = request.get('enabled')
    if (enabled !== undefined && enabled !== null)
      updates.enabled = Boolean(enabled)

    const configVal = request.get('config')
    if (configVal !== undefined)
      updates.config = configVal

    const rawInterval = request.get('check_interval_seconds')
    if (rawInterval !== undefined && rawInterval !== null) {
      const checked = await checkInput<{ check_interval_seconds: number }>(
        { check_interval_seconds: rawInterval },
        { check_interval_seconds: { validator: 'positive-integer', message: 'check_interval_seconds must be a positive integer' } },
      )
      if (!checked.ok)
        return response.json({ error: checked.message }, { status: 422 })
      const interval = checked.value.check_interval_seconds
      const { plan, limits } = await planForTeam(authTeamId)
      if (interval < limits.checkIntervalFloorSeconds) {
        return response.json(
          { error: `Check interval must be at least ${limits.checkIntervalFloorSeconds}s on the ${plan} plan. Upgrade to check more frequently.` },
          { status: PAYMENT_REQUIRED },
        )
      }
      updates.check_interval_seconds = interval
    }

    const rawServerId = request.get('server_id')
    if (rawServerId !== undefined) {
      if (rawServerId === null || String(rawServerId).trim() === '') {
        updates.server_id = null
      }
      else {
        const server = await checkInput<{ server_id: number }>({ server_id: rawServerId }, { server_id: `TeamServer:${authTeamId}` })
        if (!server.ok)
          return response.json({ error: server.message }, { status: 422 })
        updates.server_id = server.value.server_id
      }
    }

    if (Object.keys(updates).length === 0)
      return response.json({ error: 'No updatable fields provided' }, { status: 422 })

    await monitor.update(updates)
    return response.json({ data: await Monitor.find(monitor.id) }, { status: 200 })
  },
})

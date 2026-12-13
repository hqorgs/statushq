import type { ReadPrincipal } from '@stacksjs/hq/service'
import { db } from '@stacksjs/database'
import { bearerKey } from './keys'
import { statushqAdapter } from './service'

export interface MonitorCheckSample {
  status: string
  responseMs: number | null
  statusCode: number | null
  checkedAt: string | null
}

export interface HqMonitorRow {
  id: string
  name: string
  url: string
  type: string
  enabled: boolean
  checkIntervalSeconds: number
  status: 'up' | 'down' | 'paused' | 'unknown'
  rawStatus: string
  uptimePercent: number | null
  avgResponseMs: number | null
  lastResponseMs: number | null
  lastCheckedAt: string | null
  consecutiveFailures: number
  checks: MonitorCheckSample[]
}

export interface HqIncidentRow {
  id: string
  monitorId: string
  monitorName: string
  status: string
  cause: string | null
  startedAt: string | null
  resolvedAt: string | null
  impactedChecks: number
}

export interface HqMonitorsPayload {
  monitors: HqMonitorRow[]
  incidents: HqIncidentRow[]
  summary: {
    total: number
    up: number
    degraded: number
    down: number
    paused: number
    unknown: number
    avgUptimePercent: number | null
    avgResponseMs: number | null
    openIncidents: number
  }
}

export interface MonitorsEndpointDeps {
  authenticateReadKey: (key: string) => Promise<ReadPrincipal | null>
  loadTeamData: (teamId: number) => Promise<HqMonitorsPayload>
}

type Row = Record<string, unknown>

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

export function normalizeMonitorStatus(raw: unknown, enabled: boolean): 'up' | 'down' | 'paused' | 'unknown' {
  if (!enabled)
    return 'paused'
  const s = String(raw ?? '').toLowerCase()
  if (s === 'up' || s === 'healthy')
    return 'up'
  if (s === 'down' || s === 'degraded' || s === 'failing' || s === 'error')
    return 'down'
  if (s === 'paused' || s === 'maintenance')
    return 'paused'
  return 'unknown'
}

export async function loadTeamMonitorsData(teamId: number): Promise<HqMonitorsPayload> {
  const monitorRows = await db
    .selectFrom('monitors')
    .where('team_id', '=', teamId)
    .selectAll()
    .orderBy('id', 'asc')
    .execute() as Row[]

  const monitorIds = monitorRows.map(r => Number(r.id)).filter(n => Number.isFinite(n))
  const checksByMonitor = new Map<number, MonitorCheckSample[]>()
  const nameByMonitor = new Map<number, string>()
  for (const r of monitorRows) {
    nameByMonitor.set(Number(r.id), String(r.name ?? ''))
  }

  if (monitorIds.length > 0) {
    // Query recent checks per monitor (bounded by index on monitor_id) so a
    // fast 10s monitor never crowds out hourly/daily monitors in a single
    // global LIMIT query.
    for (const mid of monitorIds) {
      const checkRows = await db
        .selectFrom('check_results')
        .where('monitor_id', '=', mid)
        .select(['status', 'response_time_ms', 'status_code', 'checked_at'])
        .orderBy('id', 'desc')
        .limit(24)
        .execute() as Row[]

      checksByMonitor.set(mid, checkRows.map(row => ({
        status: String(row.status ?? 'unknown'),
        responseMs: row.response_time_ms == null ? null : Number(row.response_time_ms),
        statusCode: row.status_code == null ? null : Number(row.status_code),
        checkedAt: row.checked_at ? String(row.checked_at) : null,
      })))
    }
  }

  let incidents: HqIncidentRow[] = []
  let openIncidentsCount = 0
  if (monitorIds.length > 0) {
    const incRows = await db
      .selectFrom('incidents')
      .where('monitor_id', 'in', monitorIds)
      .select(['id', 'monitor_id', 'status', 'cause', 'started_at', 'resolved_at', 'impacted_checks'])
      .orderBy('id', 'desc')
      .limit(25)
      .execute() as Row[]

    const openRows = await db
      .selectFrom('incidents')
      .where('monitor_id', 'in', monitorIds)
      .where('status', '!=', 'resolved')
      .select(['id'])
      .execute() as Row[]
    openIncidentsCount = openRows.length

    incidents = incRows.map((row) => {
      const mid = Number(row.monitor_id)
      return {
        id: String(row.id),
        monitorId: String(mid),
        monitorName: nameByMonitor.get(mid) ?? `Monitor #${mid}`,
        status: String(row.status ?? 'open'),
        cause: row.cause ? String(row.cause) : null,
        startedAt: row.started_at ? String(row.started_at) : null,
        resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
        impactedChecks: Number(row.impacted_checks ?? 0),
      }
    })
  }

  let up = 0
  let degraded = 0
  let down = 0
  let paused = 0
  let unknown = 0
  const uptimes: number[] = []
  const latencies: number[] = []

  const monitors: HqMonitorRow[] = monitorRows.map((row) => {
    const mid = Number(row.id)
    const enabled = row.enabled === true || row.enabled === 1 || row.enabled === '1'
    const rawStatus = enabled ? String(row.status ?? 'unknown').toLowerCase() : 'paused'
    const status = normalizeMonitorStatus(row.status, enabled)
    const recentDesc = checksByMonitor.get(mid) ?? []
    const checks = [...recentDesc].reverse()

    let uptimePercent: number | null = null
    if (checks.length > 0) {
      const okCount = checks.filter(c => c.status === 'up' || c.status === 'healthy').length
      uptimePercent = Math.round((okCount / checks.length) * 1000) / 10
      uptimes.push(uptimePercent)
    }

    const msValues = checks.map(c => c.responseMs).filter((v): v is number => v !== null && Number.isFinite(v))
    const avgResponseMs = msValues.length > 0
      ? Math.round(msValues.reduce((sum, v) => sum + v, 0) / msValues.length)
      : null
    if (avgResponseMs !== null)
      latencies.push(avgResponseMs)
    const lastResponseMs = recentDesc[0]?.responseMs ?? null

    if (rawStatus === 'degraded')
      degraded++
    else if (status === 'up')
      up++
    else if (status === 'down')
      down++
    else if (status === 'paused')
      paused++
    else
      unknown++

    return {
      id: String(mid),
      name: String(row.name ?? ''),
      url: String(row.url ?? ''),
      type: String(row.type ?? 'http'),
      enabled,
      checkIntervalSeconds: Number(row.check_interval_seconds ?? 60),
      status,
      rawStatus,
      uptimePercent,
      avgResponseMs,
      lastResponseMs,
      lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : null,
      consecutiveFailures: Number(row.consecutive_failures ?? 0),
      checks,
    }
  })

  const avgUptimePercent = uptimes.length > 0
    ? Math.round((uptimes.reduce((sum, v) => sum + v, 0) / uptimes.length) * 100) / 100
    : null
  const avgResponseMs = latencies.length > 0
    ? Math.round(latencies.reduce((sum, v) => sum + v, 0) / latencies.length)
    : null
  const openIncidents = openIncidentsCount

  return {
    monitors,
    incidents,
    summary: {
      total: monitors.length,
      up,
      degraded,
      down,
      paused,
      unknown,
      avgUptimePercent,
      avgResponseMs,
      openIncidents,
    },
  }
}

export async function handleMonitorsRequest(
  headers: { get: (name: string) => string | null },
  deps: MonitorsEndpointDeps = {
    authenticateReadKey: key => statushqAdapter.authenticateReadKey
      ? statushqAdapter.authenticateReadKey(key)
      : Promise.resolve(null),
    loadTeamData: loadTeamMonitorsData,
  },
): Promise<Response> {
  const key = bearerKey(headers)
  if (!key)
    return json({ error: 'unauthorized' }, 401)
  const principal = await deps.authenticateReadKey(key)
  if (!principal)
    return json({ error: 'unauthorized' }, 401)

  const teamId = Number(principal.owner)
  if (!Number.isFinite(teamId))
    return json({ error: 'unauthorized' }, 401)

  const payload = await deps.loadTeamData(teamId)
  return json(payload, 200)
}

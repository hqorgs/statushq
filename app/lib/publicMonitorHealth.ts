interface Reading {
  enabled: unknown
  last_checked_at: unknown
  status: unknown
}

export function publicMonitorStatus(reading: Reading): string {
  if (reading.enabled !== true && reading.enabled !== 1 && reading.enabled !== '1')
    return 'unknown'
  if (!reading.last_checked_at || !Number.isFinite(Date.parse(String(reading.last_checked_at))))
    return 'unknown'
  const status = reading.status
  return status === 'up' || status === 'down' || status === 'degraded' ? status : 'unknown'
}

export function publicPageHealth(monitors: readonly { status: string, inMaintenance?: boolean }[]) {
  const active = monitors.filter(m => !m.inMaintenance)
  if (active.some(m => m.status === 'down'))
    return { label: 'major_outage', tone: 'down' }
  if (active.some(m => m.status === 'degraded'))
    return { label: 'partial_outage', tone: 'degraded' }
  if (!monitors.length || active.some(m => m.status !== 'up'))
    return { label: 'no_data', tone: 'unknown' }
  if (active.length < monitors.length)
    return { label: 'maintenance', tone: 'maintenance' }
  return { label: 'all_operational', tone: 'up' }
}

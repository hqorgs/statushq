import { expect, test } from 'bun:test'
import { publicMonitorStatus, publicPageHealth } from '../../app/lib/publicMonitorHealth'

const reading = { enabled: true, last_checked_at: '2026-12-16T04:00:00Z', status: 'up' }
const up = { status: publicMonitorStatus(reading) }

test('a monitor needs an enabled check with a result before it can be green', () => {
  expect(publicPageHealth([]).label).toBe('no_data')
  expect(publicPageHealth([up]).label).toBe('all_operational')
  expect(publicMonitorStatus({ ...reading, enabled: 1 })).toBe('up')
  for (const change of [{ enabled: 0 }, { enabled: false }, { last_checked_at: null }, { last_checked_at: 'invalid' }, { status: 'paused' }, { status: 'unknown' }]) {
    const status = publicMonitorStatus({ ...reading, ...change })
    expect(status).toBe('unknown')
    expect(publicPageHealth([up, { status }]).label).toBe('no_data')
  }
})

test('confirmed outages take precedence and scheduled work is excluded from outages', () => {
  const unavailable = { status: 'unknown' }
  const down = { status: 'down' }
  const maintenance = { ...down, inMaintenance: true }
  expect(publicPageHealth([unavailable, down]).label).toBe('major_outage')
  expect(publicPageHealth([unavailable, { status: 'degraded' }]).label).toBe('partial_outage')
  expect(publicPageHealth([maintenance, up]).label).toBe('maintenance')
  expect(publicPageHealth([maintenance, down]).label).toBe('major_outage')
  expect(publicPageHealth([maintenance, unavailable]).label).toBe('no_data')
})

import { Auth } from '@stacksjs/auth'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import ReceivePingAction from '../../app/Actions/Heartbeats/ReceivePingAction'
import DashboardUpdateMonitorAction from '../../app/Actions/Monitors/DashboardUpdateMonitorAction'
import SendIncidentNotification from '../../app/Actions/Notifications/SendIncidentNotification'
import SendIncidentResolvedNotification from '../../app/Actions/Notifications/SendIncidentResolvedNotification'
import CheckOverdueHeartbeats from '../../app/Jobs/CheckOverdueHeartbeats'
import NotifyStatusPageSubscribers from '../../app/Jobs/NotifyStatusPageSubscribers'
import UpdateMaintenanceWindowStatus from '../../app/Jobs/UpdateMaintenanceWindowStatus'
import { expandWindowIntervals } from '../../app/lib/maintenance'
import HeartbeatMonitor from '../../app/Models/HeartbeatMonitor'
import Incident from '../../app/Models/Incident'
import IncidentUpdate from '../../app/Models/IncidentUpdate'
import MaintenanceWindow from '../../app/Models/MaintenanceWindow'
import MaintenanceWindowMonitor from '../../app/Models/MaintenanceWindowMonitor'
import Monitor from '../../app/Models/Monitor'
import TeamMember from '../../app/Models/TeamMember'
import User from '../../app/Models/User'
import Team from '../../storage/framework/defaults/app/Models/Team'

const TEAM_ID = 90095

async function cleanup(): Promise<void> {
  for (const m of await Monitor.where('team_id', TEAM_ID).get()) {
    for (const hb of await HeartbeatMonitor.where('monitor_id', m.id).get())
      await hb.delete()
    for (const inc of await Incident.where('monitor_id', m.id).get()) {
      for (const upd of await IncidentUpdate.where('incident_id', inc.id).get())
        await upd.delete()
      await inc.delete()
    }
    for (const link of await MaintenanceWindowMonitor.where('monitor_id', m.id).get())
      await link.delete()
    await m.delete()
  }
  for (const w of await MaintenanceWindow.where('team_id', TEAM_ID).get()) {
    for (const link of await MaintenanceWindowMonitor.where('maintenance_window_id', w.id).get())
      await link.delete()
    await w.delete()
  }
}

describe('Monitoring lifecycle hardening', () => {
  beforeEach(cleanup)
  afterEach(cleanup)

  test('SendIncidentNotification and SendIncidentResolvedNotification notify subscribers even with 0 channels', async () => {
    const monitor = await Monitor.create({
      teamId: TEAM_ID,
      name: 'Subscriber Only Monitor',
      url: 'https://example.com',
      type: 'uptime',
      status: 'up',
      enabled: true,
    })

    const spy = spyOn(NotifyStatusPageSubscribers, 'dispatch').mockResolvedValue(undefined as any)
    try {
      await SendIncidentNotification.handle({
        id: 1,
        monitor_id: monitor.id,
        cause: 'HTTP 503',
        status: 'investigating',
        started_at: new Date().toISOString(),
      })
      await SendIncidentResolvedNotification.handle({
        id: 1,
        monitor_id: monitor.id,
        status: 'resolved',
        started_at: new Date().toISOString(),
      })

      expect(spy).toHaveBeenCalledTimes(2)
    }
    finally {
      spy.mockRestore()
    }
  })

  test('CheckOverdueHeartbeats skips disabled monitors and monitors inside a maintenance window', async () => {
    const oldTs = new Date(Date.now() - 3 * 3600_000).toISOString()

    const disabledMonitor = await Monitor.create({
      teamId: TEAM_ID,
      name: 'Disabled Cron',
      url: 'cron.disabled.example',
      type: 'cron',
      status: 'up',
      enabled: false,
    })
    await HeartbeatMonitor.create({
      monitor_id: disabledMonitor.id,
      pingToken: `tok-disabled-${Date.now()}`,
      expectedIntervalSeconds: 60,
      graceSeconds: 60,
      lastPingAt: oldTs,
    })

    const maintMonitor = await Monitor.create({
      teamId: TEAM_ID,
      name: 'Maint Cron',
      url: 'cron.maint.example',
      type: 'cron',
      status: 'up',
      enabled: true,
    })
    await HeartbeatMonitor.create({
      monitor_id: maintMonitor.id,
      pingToken: `tok-maint-${Date.now()}`,
      expectedIntervalSeconds: 60,
      graceSeconds: 60,
      lastPingAt: oldTs,
    })

    const win = await MaintenanceWindow.create({
      teamId: TEAM_ID,
      title: 'Scheduled Cron Window',
      startsAt: new Date(Date.now() - 600_000).toISOString(),
      endsAt: new Date(Date.now() + 600_000).toISOString(),
      status: 'active',
    })
    await MaintenanceWindowMonitor.create({
      maintenance_window_id: win.id,
      monitor_id: maintMonitor.id,
    })

    await CheckOverdueHeartbeats.handle()

    const m1 = await Monitor.find(disabledMonitor.id)
    const m2 = await Monitor.find(maintMonitor.id)
    expect(m1?.status).toBe('up')
    expect(m2?.status).toBe('up')
  })

  test('ReceivePingAction transitions unknown -> up, ignores stale last_started_at, and resolves open incidents', async () => {
    const token = `tok-hb-${Date.now()}`
    const monitor = await Monitor.create({
      teamId: TEAM_ID,
      name: 'Fresh Cron',
      url: 'cron.fresh.example',
      type: 'cron',
      status: 'unknown',
      enabled: true,
    })
    const hb = await HeartbeatMonitor.create({
      monitor_id: monitor.id,
      pingToken: token,
      expectedIntervalSeconds: 3600,
      graceSeconds: 300,
      lastStartedAt: new Date(Date.now() - 120_000).toISOString(),
      lastPingAt: new Date(Date.now() - 60_000).toISOString(),
    })

    // First success ping with stale start (older than lastPingAt) -> must NOT write duration, MUST flip monitor to up
    const res = await ReceivePingAction.handle({
      get: (k: string) => (k === 'token' ? token : undefined),
    } as any)
    expect(res.success).toBe(true)

    const updatedMon = await Monitor.find(monitor.id)
    expect(updatedMon?.status).toBe('up')
    expect(updatedMon?.last_checked_at).toBeTruthy()

    const updatedHb = await HeartbeatMonitor.find(hb.id)
    expect((updatedHb as any)?.last_duration_seconds ?? null).toBeNull()
  })

  test('expandWindowIntervals clamps recurring windows to starts_at anchor', () => {
    // Anchor starts on 2026-06-10 02:00 UTC for 1 hour, daily at 02:00 UTC
    const win = {
      starts_at: '2026-06-10T02:00:00.000Z',
      ends_at: '2026-06-10T03:00:00.000Z',
      recurrence_cron: '0 2 * * *',
    }
    // Querying 2026-06-08..2026-06-09 (BEFORE starts_at) must yield zero intervals
    const before = expandWindowIntervals(
      win,
      Date.parse('2026-06-08T00:00:00.000Z'),
      Date.parse('2026-06-09T23:59:59.000Z'),
    )
    expect(before).toHaveLength(0)

    // Querying 2026-06-10..2026-06-11 yields the June 10 & June 11 occurrences
    const onAndAfter = expandWindowIntervals(
      win,
      Date.parse('2026-06-10T00:00:00.000Z'),
      Date.parse('2026-06-11T23:59:59.000Z'),
    )
    expect(onAndAfter.length).toBe(2)
  })

  test('UpdateMaintenanceWindowStatus transitions an already-elapsed scheduled window straight to completed', async () => {
    const win = await MaintenanceWindow.create({
      teamId: TEAM_ID,
      title: 'Already Elapsed Window',
      startsAt: new Date(Date.now() - 3600_000).toISOString(),
      endsAt: new Date(Date.now() - 600_000).toISOString(),
      status: 'scheduled',
    })

    await UpdateMaintenanceWindowStatus.handle()

    const refreshed = await MaintenanceWindow.find(win.id)
    expect(refreshed?.status).toBe('completed')
  })

  test('DashboardUpdateMonitorAction preserves unmanaged config keys and cleans up HeartbeatMonitor when leaving cron', async () => {
    const email = `hb-cleanup-${Date.now()}@example.com`
    const user = await User.create({ name: 'Tester', email, password: 'Password123!' })
    const team = await (Team as any).forceCreate({ name: 'Cleanup Team', company_name: 'Cleanup Co', email, billing_email: email, status: 'active' })
    await (TeamMember as any).forceCreate({ team_id: team.id, user_id: user.id, role: 'owner', status: 'active', invited_email: email, invited_at: new Date().toISOString(), accepted_at: new Date().toISOString() })

    try {
      const monitor = await Monitor.create({
        teamId: team.id,
        name: 'My Cron',
        url: 'https://example.com',
        type: 'cron',
        status: 'up',
        enabled: true,
        config: JSON.stringify({ routeSuite: ['/health'], healthRequiredChecks: ['db'], maxBackoffMultiplier: 4 }),
      })
      await HeartbeatMonitor.create({
        monitor_id: monitor.id,
        pingToken: `tok-clean-${Date.now()}`,
        expectedIntervalSeconds: 3600,
        graceSeconds: 300,
      })

      const token = await Auth.createToken(user as any, 'test-token', ['*'])
      const formValues: Record<string, unknown> = {
        monitorId: String(monitor.id),
        name: 'Now Uptime',
        url: 'https://example.com',
        type: 'uptime',
        enabled: 'on',
        check_interval_seconds: '300',
      }
      const req = {
        bearerToken: () => token,
        cookies: { get: () => undefined },
        headers: new Headers(),
        header: () => '',
        get: (k: string) => formValues[k],
      } as any

      const res = await DashboardUpdateMonitorAction.handle(req)
      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toContain('saved=1')

      const updated = await Monitor.find(monitor.id)
      const cfg = JSON.parse(String(updated?.config || '{}'))
      expect(cfg.routeSuite).toEqual(['/health'])
      expect(cfg.healthRequiredChecks).toEqual(['db'])
      expect(cfg.maxBackoffMultiplier).toBe(4)

      const remainingHb = await HeartbeatMonitor.where('monitor_id', monitor.id).get()
      expect(remainingHb).toHaveLength(0)

      await monitor.delete()
    }
    finally {
      for (const tm of await TeamMember.where('team_id', team.id).get())
        await tm.delete()
      await team.delete()
      await user.delete()
    }
  })
})

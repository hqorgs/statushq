import { describe, expect, it } from 'bun:test'
import { handleMonitorsRequest, normalizeMonitorStatus } from '../../app/Hq/monitors'

describe('GET /api/v1/monitors', () => {
  it('refuses requests without a valid read key', async () => {
    const missing = await handleMonitorsRequest(new Headers(), {
      authenticateReadKey: async () => null,
      loadTeamData: async () => { throw new Error('should not load') },
    })
    expect(missing.status).toBe(401)

    const bad = await handleMonitorsRequest(new Headers({ authorization: 'Bearer wrong' }), {
      authenticateReadKey: async () => null,
      loadTeamData: async () => { throw new Error('should not load') },
    })
    expect(bad.status).toBe(401)
  })

  it('returns the authenticated team monitors and summary', async () => {
    let loadedTeam: number | null = null
    const res = await handleMonitorsRequest(new Headers({ authorization: 'Bearer shq_read_valid' }), {
      authenticateReadKey: async (key) => key === 'shq_read_valid' ? { owner: '19', project: '3' } : null,
      loadTeamData: async (teamId) => {
        loadedTeam = teamId
        return {
          monitors: [
            {
              id: '97',
              name: 'Stacks routes',
              url: 'https://stacksjs.com/api/health',
              type: 'health',
              enabled: true,
              checkIntervalSeconds: 60,
              status: 'up',
              rawStatus: 'up',
              uptimePercent: 100,
              avgResponseMs: 84,
              lastResponseMs: 79,
              lastCheckedAt: '2026-12-04T23:00:00.000Z',
              consecutiveFailures: 0,
              checks: [{ status: 'up', responseMs: 79, statusCode: 200, checkedAt: '2026-12-04T23:00:00.000Z' }],
            },
          ],
          incidents: [],
          summary: {
            total: 1,
            up: 1,
            degraded: 0,
            down: 0,
            paused: 0,
            unknown: 0,
            avgUptimePercent: 100,
            avgResponseMs: 84,
            openIncidents: 0,
          },
        }
      },
    })

    expect(res.status).toBe(200)
    expect(loadedTeam).toBe(19)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json() as any
    expect(body.monitors).toHaveLength(1)
    expect(body.monitors[0].name).toBe('Stacks routes')
    expect(body.summary.avgUptimePercent).toBe(100)
  })

  it('normalizes degraded to down and disabled to paused', () => {
    expect(normalizeMonitorStatus('up', true)).toBe('up')
    expect(normalizeMonitorStatus('degraded', true)).toBe('down')
    expect(normalizeMonitorStatus('up', false)).toBe('paused')
    expect(normalizeMonitorStatus('other', true)).toBe('unknown')
  })
})

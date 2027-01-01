import { describe, expect, it } from 'bun:test'
import { countLabel, fetchStatusDashboard, formatIncidentTime, maskStatusKey, normalizeStatusHost, parseUsageMeters, pollBrowserConnect, startBrowserConnect, verifyAndSaveKey } from '../../resources/native/status-client'

describe('StatusHQ native client', () => {
  it('normalizes hosts and masks keys', () => {
    expect(normalizeStatusHost('statushq.org')).toBe('https://statushq.org')
    expect(maskStatusKey('shq_read_1234567890abcd')).toBe('shq_read_1...abcd')
  })

  it('parses bare usage meter arrays and reads m.meter labels', () => {
    const meters = parseUsageMeters([{ meter: 'monitors', used: 4, limit: 10 }])
    expect(meters).toEqual([{ label: 'monitors', used: 4, limit: 10 }])
  })

  it('preserves confirmCode and uses /cli/connect?code= fallback during browser sign-in', async () => {
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/cli/connect')) {
        return Response.json({ code: 'secret_poll_code_123', confirmCode: 'ABCD-1234' })
      }
      if (url.includes('/api/cli/connect/secret_poll_code_123')) {
        return Response.json({ readKey: 'shq_read_from_connect_12345', project: { name: 'Acme Status' } })
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    const session = await startBrowserConnect('https://statushq.org', 'StatusHQ macOS', fetcher)
    expect(session.confirmCode).toBe('ABCD-1234')
    expect(session.approveUrl).toBe('https://statushq.org/cli/connect?code=secret_poll_code_123')

    const polled = await pollBrowserConnect(session, fetcher)
    expect(polled.status).toBe('approved')
    expect(polled.profile?.name).toBe('Acme Status')
  })

  it('verifies read key and fetches monitors and incidents', async () => {
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/api/v1/usage'))
        return Response.json({ meters: [{ label: 'Monitors', used: 4, limit: 50 }] })
      if (url.endsWith('/api/v1/monitors')) {
        return Response.json({
          monitors: [{ id: '1', name: 'API', url: 'https://api.example.com', status: 'up', uptimePercent: 99.9, avgResponseMs: 82, lastResponseMs: 75 }],
          incidents: [],
          summary: { total: 1, up: 1, degraded: 0, down: 0, avgUptimePercent: 99.9, avgResponseMs: 82, openIncidents: 0 },
        })
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    const saved = await verifyAndSaveKey('https://statushq.org', 'shq_read_secret1234', 'Prod', fetcher)
    const dash = await fetchStatusDashboard(saved.profile, fetcher)
    expect(dash.summary.up).toBe(1)
    expect(dash.monitors[0]?.name).toBe('API')
  })

  it('formats incident times for people, not as raw ISO strings', () => {
    // Local time, so build the expectation from the same instant.
    const at = new Date(2027, 0, 1, 13, 7)
    expect(formatIncidentTime(at.toISOString())).toBe('Jan 1, 1:07 PM')
    expect(formatIncidentTime(new Date(2026, 11, 31, 0, 30).toISOString())).toBe('Dec 31, 12:30 AM')
    expect(formatIncidentTime(null)).toBe('')
    expect(formatIncidentTime('not a date')).toBe('not a date')
  })

  it('pairs counts with the right noun form', () => {
    expect(countLabel(1, 'open incident', 'open incidents')).toBe('1 open incident')
    expect(countLabel(0, 'open incident', 'open incidents')).toBe('0 open incidents')
    expect(countLabel(2, 'monitor', 'monitors')).toBe('2 monitors')
  })
})

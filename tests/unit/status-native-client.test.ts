import { describe, expect, it } from 'bun:test'
import { fetchStatusDashboard, maskStatusKey, normalizeStatusHost, parseUsageMeters, pollBrowserConnect, startBrowserConnect, verifyAndSaveKey } from '../../resources/native/status-client'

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
})

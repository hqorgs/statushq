import { describe, expect, it } from 'bun:test'
import { fetchStatusDashboard, maskStatusKey, normalizeStatusHost, verifyAndSaveKey } from '../../resources/native/status-client'

describe('StatusHQ native client', () => {
  it('normalizes hosts and masks keys', () => {
    expect(normalizeStatusHost('statushq.org')).toBe('https://statushq.org')
    expect(maskStatusKey('shq_read_1234567890abcd')).toBe('shq_read_1...abcd')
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

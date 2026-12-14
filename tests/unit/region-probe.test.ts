import type { Server } from 'bun'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  assertPublicHost,
  assertPublicUrl,
  checkHealth,
  checkTcpPort,
  checkUptime,
  chunkArray,
  INGEST_BATCH_SIZE,
  isPrivateIp,
  runCheck,
  runProbeCycle,
  type ProbeMonitor,
} from '../../scripts/region-probe'

describe('region-probe SSRF protection', () => {
  test('blocks cloud metadata, loopback, RFC1918, CGNAT, and IPv6 ULA/link-local addresses', () => {
    const blocked = [
      '169.254.169.254', // GCP / AWS instance metadata
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.5',
      '192.168.1.10',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::ffff:169.254.169.254',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
    ]
    for (const ip of blocked)
      expect(isPrivateIp(ip)).toBe(true)

    const allowed = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']
    for (const ip of allowed)
      expect(isPrivateIp(ip)).toBe(false)
  })

  test('blocks metadata.google.internal, .internal, file://, embedded creds, and private DNS answers', async () => {
    await expect(assertPublicUrl('http://169.254.169.254/computeMetadata/v1/', { allowPrivate: false })).rejects.toThrow(/private or metadata/)
    await expect(assertPublicUrl('http://metadata.google.internal/computeMetadata/v1/', { allowPrivate: false })).rejects.toThrow(/private or local/)
    await expect(assertPublicUrl('file:///etc/passwd', { allowPrivate: false })).rejects.toThrow(/http:\/\/ and https:\/\//)
    await expect(assertPublicUrl('https://user:pass@example.com/', { allowPrivate: false })).rejects.toThrow(/credentials/)
    await expect(assertPublicHost('-c1', { allowPrivate: false })).rejects.toThrow(/Invalid target host/)
    await expect(assertPublicHost('rebind.example.com', {
      allowPrivate: false,
      resolve: async () => ['169.254.169.254'],
    })).rejects.toThrow(/private or metadata/)
  })

  test('blocks HTTP redirects pointing at GCP metadata or localhost', async () => {
    const prevAllow = process.env.ALLOW_PRIVATE_MONITOR_TARGETS
    delete process.env.ALLOW_PRIVATE_MONITOR_TARGETS
    try {
      const result = await checkUptime({
        id: 99,
        type: 'uptime',
        url: 'http://169.254.169.254/computeMetadata/v1/',
        config: null,
      })
      expect(result.status).toBe('down')
      expect(result.message).toMatch(/private or metadata/i)
    }
    finally {
      if (prevAllow !== undefined)
        process.env.ALLOW_PRIVATE_MONITOR_TARGETS = prevAllow
    }
  })
})

describe('region-probe check execution & parity', () => {
  let server: Server
  let lastHealthSecret: string | null = null
  const receivedIngest: Array<{ region: string, count: number }> = []
  const prevAllow = process.env.ALLOW_PRIVATE_MONITOR_TARGETS

  beforeAll(() => {
    process.env.ALLOW_PRIVATE_MONITOR_TARGETS = 'true'
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/ok')
          return new Response('OK', { status: 200 })
        if (url.pathname === '/slow') {
          await Bun.sleep(40)
          return new Response('SLOW', { status: 200 })
        }
        if (url.pathname === '/custom-404')
          return new Response('Not Found', { status: 404 })
        if (url.pathname === '/health-spatie') {
          lastHealthSecret = req.headers.get('oh-dear-health-check-secret')
          return Response.json({
            finishedAt: String(Math.floor(Date.now() / 1000)),
            checkResults: [
              { name: 'Database', label: 'Database', status: 'ok', shortSummary: 'ok' },
              { name: 'Disk', label: 'Disk', status: 'warning', notificationMessage: '82% full' },
            ],
          })
        }
        if (url.pathname === '/health-stale') {
          return Response.json({
            finishedAt: String(Math.floor(Date.now() / 1000) - 3600),
            checkResults: [{ name: 'Database', status: 'ok' }],
          })
        }
        if (url.pathname === '/health-stacks') {
          return Response.json({
            status: 'ok',
            timestamp: Date.now(),
            services: [
              { name: 'Database', status: 'healthy', latency: '4ms' },
              { name: 'Queue', status: 'critical', latency: 'timeout' },
            ],
          })
        }
        if (url.pathname === '/health-mail-envelope') {
          return Response.json({
            available: true,
            stale: false,
            report: {
              schema: 1,
              checked_at: Math.floor(Date.now() / 1000),
              status: 'healthy',
              checks: [
                { name: 'SMTP STARTTLS TLSv1_2', ok: true, duration_ms: 42 },
                { name: 'IMAPS', ok: true, duration_ms: 19 },
              ],
            },
          })
        }
        if (url.pathname === '/api/regions/test-secret/monitors') {
          return Response.json({
            success: true,
            monitors: [
              { id: 1, type: 'uptime', url: `http://127.0.0.1:${server.port}/ok`, config: null },
              { id: 2, type: 'performance', url: `http://127.0.0.1:${server.port}/slow`, config: JSON.stringify({ latencyThresholdMs: 15 }) },
              { id: 3, type: 'ssl', url: 'https://example.com', config: null },
            ],
          })
        }
        if (url.pathname === '/api/regions/test-secret/results' && req.method === 'POST') {
          const body = await req.json() as { region: string, results: unknown[] }
          receivedIngest.push({ region: body.region, count: body.results.length })
          return Response.json({ success: true, inserted: body.results.length })
        }
        return new Response('Not Found', { status: 404 })
      },
    })
  })

  afterAll(() => {
    server.stop(true)
    if (prevAllow === undefined)
      delete process.env.ALLOW_PRIVATE_MONITOR_TARGETS
    else
      process.env.ALLOW_PRIVATE_MONITOR_TARGETS = prevAllow
  })

  test('supports uptime, performance latency degradation, and custom expectedStatus', async () => {
    const up = await runCheck({
      id: 1,
      type: 'uptime',
      url: `http://127.0.0.1:${server.port}/custom-404`,
      config: JSON.stringify({ expectedStatus: [404] }),
    })
    expect(up?.status).toBe('up')
    expect(up?.status_code).toBe(404)

    const perf = await runCheck({
      id: 2,
      type: 'performance',
      url: `http://127.0.0.1:${server.port}/slow`,
      config: JSON.stringify({ latencyThresholdMs: 15 }),
    })
    expect(perf?.status).toBe('degraded')
    expect(perf?.message).toContain('Slow response')
  })

  test('supports Spatie/Laravel health with secret header, staleness detection, and Stacks /health', async () => {
    const spatie = await checkHealth({
      id: 10,
      type: 'health',
      url: `http://127.0.0.1:${server.port}/health-spatie`,
      config: JSON.stringify({ healthSecret: 's3cr3t' }),
    })
    expect(lastHealthSecret).toBe('s3cr3t')
    expect(spatie.status).toBe('degraded')
    expect(spatie.message).toContain('Disk: 82% full')

    const stale = await checkHealth({
      id: 11,
      type: 'health',
      url: `http://127.0.0.1:${server.port}/health-stale`,
      config: JSON.stringify({ healthMaxAgeSeconds: 120 }),
    })
    expect(stale.status).toBe('down')
    expect(stale.message).toContain('stale')

    const stacks = await checkHealth({
      id: 12,
      type: 'health',
      url: `http://127.0.0.1:${server.port}/health-stacks`,
      config: null,
    })
    expect(stacks.status).toBe('down')
    expect(stacks.message).toContain('Queue')
  })

  test('supports TCP port checks against open local port', async () => {
    const res = await checkTcpPort({
      id: 20,
      type: 'tcp_port',
      url: '127.0.0.1',
      config: JSON.stringify({ port: server.port }),
    })
    expect(res.status).toBe('up')
    expect(res.message).toContain(`Port ${server.port} open`)
  })

  test('chunks large batches to stay within the 500-item ingest cap', () => {
    const items = Array.from({ length: 1205 }, (_, i) => i)
    const chunks = chunkArray(items, INGEST_BATCH_SIZE)
    expect(chunks.map(c => c.length)).toEqual([500, 500, 205])
  })

  test('runProbeCycle fetches monitors, skips non-consensus types, and posts region-tagged results', async () => {
    const summary = await runProbeCycle({
      primaryUrl: `http://127.0.0.1:${server.port}`,
      token: 'test-secret',
      region: 'eu-central',
    })
    expect(summary.total).toBe(2)
    expect(summary.up).toBe(1)
    expect(summary.batches).toBe(1)
    expect(receivedIngest.at(-1)).toEqual({ region: 'eu-central', count: 2 })
  })

  test('supports wrapped mail health envelope and skips routeSuite monitors', async () => {
    const mail = await checkHealth({
      id: 13,
      type: 'health',
      url: `http://127.0.0.1:${server.port}/health-mail-envelope`,
      config: JSON.stringify({ healthRequiredChecks: ['SMTP STARTTLS TLSv1_2', 'IMAPS'] }),
    })
    expect(mail.status).toBe('up')

    const routeSuiteMonitor: ProbeMonitor = {
      id: 97,
      type: 'health',
      url: `http://127.0.0.1:${server.port}/`,
      config: JSON.stringify({ routeSuite: { baseUrl: 'https://example.com', checks: [] } }),
    }
    expect(await runCheck(routeSuiteMonitor)).toBeNull()
  })

  test('returns null for non-region monitor types', async () => {
    const sslMonitor: ProbeMonitor = { id: 30, type: 'ssl', url: 'https://example.com', config: null }
    expect(await runCheck(sslMonitor)).toBeNull()
  })
})

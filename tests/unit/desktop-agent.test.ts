import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStatusHqDesktopAgent } from '../../app/Desktop/Agent'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'statushq-desktop-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0)
    rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('StatusHQ desktop agent', () => {
  it('verifies and saves read key with 0600 permissions and masks it in state', async () => {
    const dir = tempDir()
    const agent = createStatusHqDesktopAgent({
      dataDir: dir,
      env: {},
      stacksRegistryPath: join(dir, 'stacks-hq.json'),
      fetcher: (async (input: RequestInfo | URL) => {
        const u = String(input)
        if (u.endsWith('/api/v1/usage'))
          return new Response(JSON.stringify([{ meter: 'monitors', used: 2, limit: 10, state: 'ok' }]), { status: 200 })
        if (u.endsWith('/api/v1/monitors')) {
          return new Response(JSON.stringify({
            monitors: [{ id: '97', name: 'Stacks routes', url: 'https://stacksjs.com', status: 'up', rawStatus: 'up', avgResponseMs: 92, uptimePercent: 100, checks: [] }],
            incidents: [],
            summary: { total: 1, up: 1, degraded: 0, down: 0, paused: 0, unknown: 0, avgUptimePercent: 100, avgResponseMs: 92, openIncidents: 0 },
          }), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      }) as typeof fetch,
    })

    const initial = await (await agent.handle(new Request('http://127.0.0.1/__desktop/state'))!).json() as any
    expect(initial.connected).toBe(false)

    const saveRes = await agent.handle(new Request('http://127.0.0.1/__desktop/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://statushq.org', readKey: 'shq_read_secret_value_1234567890' }),
    }))
    expect(saveRes?.status).toBe(200)
    expect(statSync(join(dir, 'profiles.json')).mode & 0o777).toBe(0o600)

    agent.applyDeepLink('statushq://monitors/97')
    const intentRes = await (await agent.handle(new Request('http://127.0.0.1/__desktop/intent'))!).json() as any
    expect(intentRes.intent).toEqual({ tab: 'monitors', resourceId: '97' })

    const overview = await (await agent.handle(new Request('http://127.0.0.1/__desktop/overview'))!).json() as any
    expect(overview.connected).toBe(true)
    expect(overview.monitorsSupported).toBe(true)
    expect(overview.monitors).toHaveLength(1)
    expect(overview.summary.p50ResponseMs).toBe(92)
    expect(overview.keyHint).not.toContain('secret_value_123456')
  })

  it('gracefully falls back when /api/v1/monitors returns 404 on an older server', async () => {
    const dir = tempDir()
    const agent = createStatusHqDesktopAgent({
      dataDir: dir,
      env: { STATUSHQ_READ_KEY: 'shq_read_env_key_1234567890' },
      stacksRegistryPath: join(dir, 'stacks-hq.json'),
      fetcher: (async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/api/v1/usage'))
          return new Response(JSON.stringify([{ meter: 'monitors', used: 3, limit: 10, state: 'ok' }]), { status: 200 })
        return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })
      }) as typeof fetch,
    })

    const overview = await (await agent.handle(new Request('http://127.0.0.1/__desktop/overview'))!).json() as any
    expect(overview.connected).toBe(true)
    expect(overview.monitorsSupported).toBe(false)
    expect(overview.usage).toHaveLength(1)
  })
})

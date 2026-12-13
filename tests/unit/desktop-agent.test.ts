import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStatusHqDesktopAgent } from '../../app/Desktop/Agent'
import { createNativeDesktopAgentHandler } from '../../app/Desktop/local-discovery'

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

  it('rejects cross-origin and non-loopback Host requests to desktop agent endpoints', async () => {
    const dir = tempDir()
    const agent = createStatusHqDesktopAgent({ dataDir: dir, env: {}, stacksRegistryPath: join(dir, 'stacks-hq.json') })

    const evilOrigin = await agent.handle(new Request('http://127.0.0.1/__desktop/state', {
      headers: { Origin: 'https://evil.example' },
    }))
    expect(evilOrigin?.status).toBe(403)

    const rebindHost = await agent.handle(new Request('http://127.0.0.1/__desktop/state', {
      headers: { Host: 'evil.example:3000' },
    }))
    expect(rebindHost?.status).toBe(403)

    const crossSite = await agent.handle(new Request('http://127.0.0.1/__desktop/state', {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    }))
    expect(crossSite?.status).toBe(403)
  })

  it('constrains local-discovery scanRoots inside $HOME and preserves multiple workspaces on the same host', async () => {
    const dir = tempDir()
    const handler = createNativeDesktopAgentHandler({
      service: 'statushq',
      defaultUrl: 'https://statushq.org',
      defaultName: 'StatusHQ',
      urlKeys: ['STATUSHQ_URL'],
      readKeyKeys: ['STATUSHQ_READ_KEY'],
    }, { dataDir: dir, stacksRegistryPath: join(dir, 'stacks-hq.json') })

    // Cross-origin request to local-discovery must be blocked
    const blocked = await handler(new Request('http://127.0.0.1/__desktop/local-projects', {
      headers: { Origin: 'https://attacker.test' },
    }))
    expect(blocked.status).toBe(403)

    // Attempt to set scanRoots outside $HOME (/etc) must be rejected / sanitized
    const settingsRes = await handler(new Request('http://127.0.0.1/__desktop/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scanRoots: ['/etc', '/var/log'] }),
    }))
    expect(settingsRes.status).toBe(200)
    const settingsBody = await settingsRes.json() as any
    expect(settingsBody.settings.scanRoots).not.toContain('/etc')
    expect(settingsBody.settings.scanRoots).not.toContain('/var/log')

    // Saving two distinct workspaces on the same host must NOT overwrite each other
    await handler(new Request('http://127.0.0.1/__desktop/local-projects/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://statushq.org', readKey: 'shq_read_workspace_one_111111', name: 'Workspace One' }),
    }))
    const secondSave = await handler(new Request('http://127.0.0.1/__desktop/local-projects/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://statushq.org', readKey: 'shq_read_workspace_two_222222', name: 'Workspace Two' }),
    }))
    const secondBody = await secondSave.json() as any
    const savedNames = secondBody.snapshot.profiles.filter((p: any) => p.source === 'saved').map((p: any) => p.name)
    expect(savedNames).toContain('Workspace One')
    expect(savedNames).toContain('Workspace Two')
  })
})

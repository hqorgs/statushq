import type { WebviewAgentModule } from '@stacksjs/desktop-build'
import type { DeepLinkIntent } from './profiles'
import process from 'node:process'
import { createProfileManager, maskKey, normalizeHost, parseDeepLink } from './profiles'

export interface StatusHqDesktopAgentOptions {
  dataDir: string
  env?: Record<string, string | undefined>
  fetcher?: typeof fetch
  stacksRegistryPath?: string
}

const DEFAULT_URL = 'https://statushq.org'

function isTrustedDesktopRequest(request: Request): boolean {
  const url = new URL(request.url)
  const hostHeader = (request.headers.get('host') || url.host || '').split(':')[0].toLowerCase()
  if (hostHeader && hostHeader !== '127.0.0.1' && hostHeader !== 'localhost' && hostHeader !== '[::1]')
    return false
  const origin = request.headers.get('origin')
  if (origin && origin !== 'null') {
    try {
      const originHost = new URL(origin).hostname.toLowerCase()
      if (originHost !== '127.0.0.1' && originHost !== 'localhost' && originHost !== '::1')
        return false
    }
    catch {
      return false
    }
  }
  const secFetchSite = (request.headers.get('sec-fetch-site') || '').toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'same-site' && secFetchSite !== 'none')
    return false
  return true
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
    },
  })
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0)
    return null
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[idx] ?? 0)
}

export function createStatusHqDesktopAgent(options: StatusHqDesktopAgentOptions) {
  const fetcher = options.fetcher ?? globalThis.fetch
  const profiles = createProfileManager({
    service: 'statushq',
    defaultUrl: DEFAULT_URL,
    dataDir: options.dataDir,
    env: options.env ?? process.env,
    envMapping: { urlKey: 'STATUSHQ_URL', readKeyKey: 'STATUSHQ_READ_KEY', defaultName: 'StatusHQ' },
    stacksRegistryPath: options.stacksRegistryPath,
  })
  let pendingIntent: DeepLinkIntent | null = null

  function applyDeepLink(url: string | undefined): void {
    const intent = parseDeepLink(url)
    if (!intent)
      return
    if (intent.profileId)
      profiles.selectProfile(intent.profileId)
    pendingIntent = intent
  }

  async function apiGet(host: string, path: string, readKey: string): Promise<{ status: number, ok: boolean, body: any }> {
    const res = await fetcher(`${host}${path}`, {
      headers: {
        Authorization: `Bearer ${readKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    })
    const body = await res.json().catch(() => null)
    return { status: res.status, ok: res.ok, body }
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/__desktop/'))
      return undefined
    if (!isTrustedDesktopRequest(request))
      return json({ error: 'forbidden' }, 403)

    if (request.method === 'GET' && url.pathname === '/__desktop/intent') {
      const intent = pendingIntent
      pendingIntent = null
      return json({ intent })
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/state') {
      const active = profiles.activeProfile()
      const list = profiles.summaries()
      return json({
        connected: Boolean(active),
        url: active?.url ?? DEFAULT_URL,
        keyHint: active ? maskKey(active.readKey) : '',
        project: active?.name ?? null,
        activeProfileId: list.activeId,
        profiles: list.profiles,
        source: active?.source ?? 'none',
      })
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/profiles/select') {
      const payload = await request.json().catch(() => null) as { id?: string } | null
      if (!payload?.id)
        return json({ error: 'Profile id is required.' }, 400)
      const selected = profiles.selectProfile(payload.id)
      if (!selected)
        return json({ error: 'Profile not found.' }, 404)
      return json({ ok: true, activeProfileId: selected.id, profiles: profiles.summaries().profiles })
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/config') {
      const payload = await request.json().catch(() => null) as { url?: string, readKey?: string, project?: string, name?: string } | null
      let host: string
      try {
        host = normalizeHost(payload?.url, DEFAULT_URL)
      }
      catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Invalid StatusHQ URL.' }, 400)
      }
      const readKey = String(payload?.readKey ?? '').trim()
      if (!readKey)
        return json({ error: 'Read key is required.' }, 400)

      const check = await apiGet(host, '/api/v1/usage', readKey).catch((err: unknown) => ({
        status: 0,
        ok: false,
        body: { error: err instanceof Error ? err.message : 'Could not reach StatusHQ.' },
      }))
      if (!check.ok) {
        const message = check.status === 401
          ? 'StatusHQ rejected that read key. Check that you pasted a read key (shq_read_...).'
          : (check.body?.error || `Could not verify connection (HTTP ${check.status || 'network'}).`)
        return json({ error: message }, check.status === 401 ? 401 : 502)
      }

      const saved = profiles.saveProfile({
        url: host,
        readKey,
        name: payload?.name?.trim() || payload?.project?.trim() || 'StatusHQ',
        project: payload?.project?.trim() || undefined,
      })
      return json({
        ok: true,
        connected: true,
        url: saved.url,
        keyHint: maskKey(saved.readKey),
        project: saved.name,
        activeProfileId: saved.id,
        profiles: profiles.summaries().profiles,
      })
    }

    if (request.method === 'DELETE' && (url.pathname === '/__desktop/config' || url.pathname === '/__desktop/profiles')) {
      profiles.removeProfile(url.searchParams.get('id') || undefined)
      const list = profiles.summaries()
      return json({ ok: true, connected: Boolean(profiles.activeProfile()), activeProfileId: list.activeId, profiles: list.profiles })
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/connect/start') {
      const payload = await request.json().catch(() => ({})) as { url?: string, app?: string }
      let host: string
      try {
        host = normalizeHost(payload.url, DEFAULT_URL)
      }
      catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Invalid URL.' }, 400)
      }

      try {
        const res = await fetcher(`${host}/api/cli/connect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ app: payload.app || 'StatusHQ Desktop' }),
        })
        const body = await res.json().catch(() => null) as any
        if (!res.ok || !body?.code)
          return json({ error: body?.error || `Connect request failed (HTTP ${res.status}).` }, 502)
        return json({
          host,
          code: String(body.code),
          approveUrl: String(body.approveUrl),
          confirmCode: String(body.confirmCode ?? ''),
        })
      }
      catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not reach StatusHQ.' }, 502)
      }
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/connect/poll') {
      const code = url.searchParams.get('code') ?? ''
      let host: string
      try {
        host = normalizeHost(url.searchParams.get('url'), DEFAULT_URL)
      }
      catch {
        return json({ error: 'Invalid host URL.' }, 400)
      }
      if (!code)
        return json({ error: 'Missing connect code.' }, 400)

      try {
        const res = await fetcher(`${host}/api/cli/connect/${encodeURIComponent(code)}`, {
          headers: { Accept: 'application/json' },
        })
        const body = await res.json().catch(() => null) as any
        if (res.status === 200 && body?.readKey) {
          const saved = profiles.saveProfile({
            url: host,
            readKey: String(body.readKey),
            name: body.project?.name ? String(body.project.name) : 'StatusHQ',
            project: body.project?.name ? String(body.project.name) : undefined,
          })
          return json({
            status: 'approved',
            url: host,
            keyHint: maskKey(saved.readKey),
            project: saved.name,
            activeProfileId: saved.id,
          })
        }
        if (res.status === 202 || body?.status === 'pending')
          return json({ status: 'pending' })
        return json({ status: 'expired', error: body?.error || 'Connection request expired.' })
      }
      catch (err) {
        return json({ status: 'error', error: err instanceof Error ? err.message : 'Network error.' }, 502)
      }
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/overview') {
      const conn = profiles.activeProfile()
      const list = profiles.summaries()
      if (!conn)
        return json({ connected: false, activeProfileId: null, profiles: list.profiles })

      try {
        const [usageRes, monitorsRes] = await Promise.all([
          apiGet(conn.url, '/api/v1/usage', conn.readKey),
          apiGet(conn.url, '/api/v1/monitors', conn.readKey),
        ])

        if (usageRes.status === 401)
          return json({ connected: true, authError: true, activeProfileId: conn.id, profiles: list.profiles, error: 'Read key is no longer valid. Reconnect StatusHQ.' }, 401)

        const usage = Array.isArray(usageRes.body) ? usageRes.body : (usageRes.body?.meters ?? [])
        const monitorsSupported = monitorsRes.ok && Array.isArray(monitorsRes.body?.monitors)
        const monitors = monitorsSupported ? monitorsRes.body.monitors : []
        const incidents = monitorsSupported && Array.isArray(monitorsRes.body?.incidents) ? monitorsRes.body.incidents : []

        const responseSamples: number[] = []
        for (const m of monitors) {
          if (typeof m.avgResponseMs === 'number')
            responseSamples.push(m.avgResponseMs)
        }

        const summary = monitorsSupported && monitorsRes.body?.summary
          ? {
              ...monitorsRes.body.summary,
              p50ResponseMs: percentile(responseSamples, 50),
              p95ResponseMs: percentile(responseSamples, 95),
            }
          : {
              total: monitors.length,
              up: 0,
              degraded: 0,
              down: 0,
              paused: 0,
              unknown: 0,
              avgUptimePercent: null,
              avgResponseMs: null,
              p50ResponseMs: null,
              p95ResponseMs: null,
              openIncidents: 0,
            }

        return json({
          connected: true,
          url: conn.url,
          keyHint: maskKey(conn.readKey),
          project: conn.name,
          activeProfileId: conn.id,
          profiles: list.profiles,
          fetchedAt: new Date().toISOString(),
          monitorsSupported,
          usage,
          monitors,
          incidents,
          summary,
        })
      }
      catch (err) {
        return json({
          connected: true,
          activeProfileId: conn.id,
          profiles: list.profiles,
          error: err instanceof Error ? err.message : 'Could not fetch StatusHQ telemetry.',
        }, 502)
      }
    }

    return json({ error: 'not_found' }, 404)
  }

  return { handle, applyDeepLink, profiles }
}

let agent: ReturnType<typeof createStatusHqDesktopAgent> | undefined

export default {
  async start({ dataDir, launch }) {
    agent = createStatusHqDesktopAgent({ dataDir })
    agent.applyDeepLink(launch?.url)
  },

  async secondInstance({ url }) {
    agent?.applyDeepLink(url)
  },

  async fetch(request) {
    return agent ? agent.handle(request) : undefined
  },

  async stop() {
    agent = undefined
  },
} satisfies WebviewAgentModule

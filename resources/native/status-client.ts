import type { LocalDiscoverySnapshot } from './desktop-sync'
import {
  deleteLocalProject,
  fetchLocalDiscoverySnapshot,
  notifyOtherWindows,
  openNativeSettingsWindow,
  preloadNativeSettingsWindow,
  postSaveLocalProject,
  postSelectLocalProject,
  readCraftStorage,
  saveDesktopDiscoverySettings,
  writeCraftStorage,
} from './desktop-sync'

export interface StatusProfile {
  id: string
  name: string
  url: string
  readKey: string
  source?: 'saved' | 'stacks' | 'env'
  localPath?: string
  envFile?: string
  createdAt: string
}

export interface StatusMonitor {
  id: string
  name: string
  url: string
  status: string
  rawStatus?: string
  uptimePercent: number | null
  avgResponseMs: number | null
  lastResponseMs: number | null
}

export interface StatusIncident {
  id: string
  monitorName: string
  status: string
  cause: string | null
  startedAt: string | null
  resolvedAt?: string | null
}

export interface StatusSummary {
  total: number
  up: number
  degraded: number
  down: number
  avgUptimePercent: number | null
  avgResponseMs: number | null
  openIncidents: number
}

export interface StatusUsageMeter {
  label: string
  used: number
  limit: number | null
}

export interface StatusConnectSession {
  host: string
  code: string
  approveUrl: string
  confirmCode?: string
}

export const DEFAULT_STATUS_URL = 'https://statushq.org'
const STORAGE_KEY = 'statushq.native.profiles.v1'

interface StoredProfiles {
  activeId: string
  profiles: StatusProfile[]
}

function craftHandle(): any {
  return (globalThis as Record<string, any>).craft ?? null
}

function readRawStorage(key: string): string | null {
  return readCraftStorage(key)
}

function writeRawStorage(key: string, value: string): void {
  writeCraftStorage(key, value)
}

export function normalizeStatusHost(raw: string | undefined | null): string {
  const trimmed = String(raw ?? '').trim() || DEFAULT_STATUS_URL
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(withProto)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    throw new Error('URL must start with https:// or http://')
  return parsed.origin
}

export function maskStatusKey(key: string): string {
  const k = key.trim()
  if (k.length <= 12)
    return k ? `${k.slice(0, 4)}...` : ''
  return `${k.slice(0, 10)}...${k.slice(-4)}`
}

export function loadProfiles(): StoredProfiles {
  const raw = readRawStorage(STORAGE_KEY)
  if (!raw)
    return { activeId: '', profiles: [] }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredProfiles>
    const profiles = Array.isArray(parsed.profiles) ? parsed.profiles.filter(p => p && p.id && p.url && p.readKey) : []
    const activeId = parsed.activeId && profiles.some(p => p.id === parsed.activeId)
      ? parsed.activeId
      : (profiles[0]?.id ?? '')
    return { activeId, profiles }
  }
  catch {
    return { activeId: '', profiles: [] }
  }
}

const profileListeners = new Set<() => void>()

function emitProfileChange(): void {
  for (const listener of profileListeners) {
    try {
      listener()
    }
    catch {}
  }
}

export function onProfileChange(listener: () => void): () => void {
  profileListeners.add(listener)
  return () => profileListeners.delete(listener)
}

export function saveProfiles(store: StoredProfiles): void {
  writeRawStorage(STORAGE_KEY, JSON.stringify(store))
  emitProfileChange()
}

export function activeProfile(): StatusProfile | null {
  const store = loadProfiles()
  return store.profiles.find(p => p.id === store.activeId) ?? store.profiles[0] ?? null
}

export function upsertProfile(input: { url: string, readKey: string, name?: string }): StatusProfile {
  const url = normalizeStatusHost(input.url)
  const readKey = input.readKey.trim()
  const name = (input.name ?? '').trim() || new URL(url).hostname
  const store = loadProfiles()
  const existing = store.profiles.find(p => p.url === url && p.readKey === readKey)
  if (existing) {
    existing.readKey = readKey
    existing.name = name
    existing.source = 'saved'
    store.activeId = existing.id
    saveProfiles(store)
    void postSaveLocalProject({ url, readKey, name })
    notifyOtherWindows({ type: 'hq:sync', reason: 'saved' })
    return existing
  }
  const created: StatusProfile = {
    id: `shq-${Date.now().toString(36)}`,
    name,
    url,
    readKey,
    source: 'saved',
    createdAt: new Date().toISOString(),
  }
  store.profiles.push(created)
  store.activeId = created.id
  saveProfiles(store)
  void postSaveLocalProject({ url, readKey, name })
  notifyOtherWindows({ type: 'hq:sync', reason: 'saved' })
  return created
}

export function selectProfile(id: string): StatusProfile | null {
  const store = loadProfiles()
  const target = store.profiles.find(p => p.id === id)
  if (!target)
    return null
  store.activeId = target.id
  saveProfiles(store)
  void postSelectLocalProject(target.id)
  notifyOtherWindows({ type: 'hq:sync', reason: 'selected' })
  return target
}

export function removeProfile(id?: string): void {
  const store = loadProfiles()
  const targetId = id || store.activeId
  store.profiles = store.profiles.filter(p => p.id !== targetId)
  store.activeId = store.profiles[0]?.id ?? ''
  saveProfiles(store)
  if (targetId)
    void deleteLocalProject(targetId)
  notifyOtherWindows({ type: 'hq:sync', reason: 'removed' })
}

function mergeDiscoveredProfiles(snapshot: LocalDiscoverySnapshot): StoredProfiles {
  const existing = loadProfiles()
  const manualOnly = existing.profiles.filter(p => !p.source || p.source === 'saved')
  const merged: StatusProfile[] = []
  const seen = new Set<string>()

  for (const raw of snapshot.profiles) {
    if (!raw.url || !raw.readKey)
      continue
    const key = `${raw.url}|${raw.readKey}`
    if (seen.has(key))
      continue
    seen.add(key)
    merged.push({
      id: raw.id,
      name: raw.name,
      url: raw.url,
      readKey: raw.readKey,
      source: raw.source ?? 'env',
      localPath: raw.localPath,
      envFile: raw.envFile,
      createdAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
    })
  }
  for (const p of manualOnly) {
    const key = `${p.url}|${p.readKey}`
    if (seen.has(key))
      continue
    seen.add(key)
    merged.push({ ...p, source: 'saved' })
  }

  const preferredId = existing.activeId && merged.some(p => p.id === existing.activeId)
    ? existing.activeId
    : (snapshot.activeProfileId && merged.some(p => p.id === snapshot.activeProfileId)
        ? snapshot.activeProfileId
        : (merged[0]?.id ?? ''))

  const next: StoredProfiles = { activeId: preferredId, profiles: merged }
  saveProfiles(next)
  return next
}

// eslint-disable-next-line pickier/no-unused-vars
export async function syncLocalStatusProjects(forceRescan = false): Promise<{
  store: StoredProfiles
  snapshot: LocalDiscoverySnapshot
}> {
  const snapshot = await fetchLocalDiscoverySnapshot(forceRescan)
  if (!snapshot.agentAvailable)
    return { store: loadProfiles(), snapshot }
  return { store: mergeDiscoveredProfiles(snapshot), snapshot }
}

export async function updateStatusDiscoverySettings(input: {
  autoScan?: boolean
  scanRoots?: string[]
  refreshIntervalSec?: number
  resetRoots?: boolean
}): Promise<{ store: StoredProfiles, snapshot: LocalDiscoverySnapshot }> {
  const snapshot = await saveDesktopDiscoverySettings(input)
  const store = snapshot.agentAvailable ? mergeDiscoveredProfiles(snapshot) : loadProfiles()
  notifyOtherWindows({ type: 'hq:sync', reason: 'settings' })
  return { store, snapshot }
}

export function openStatusSettings(pane?: string): boolean {
  return openNativeSettingsWindow('StatusHQ', pane)
}

export function preloadStatusSettings(): void {
  preloadNativeSettingsWindow('StatusHQ')
}

export function triggerHaptic(kind: 'selection' | 'success' | 'error' = 'selection'): void {
  try {
    const haptics = craftHandle()?.haptics
    if (!haptics)
      return
    if (kind === 'selection' && haptics.selection)
      haptics.selection()
    else if (kind === 'success' && haptics.notification)
      haptics.notification('success')
    else if (kind === 'error' && haptics.notification)
      haptics.notification('error')
  }
  catch {}
}

export function openExternalUrl(url: string): void {
  try {
    const parsed = new URL(String(url ?? '').trim())
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
      return
    const safeUrl = parsed.toString()
    const craft = craftHandle()
    if (craft?.browser?.open) {
      craft.browser.open(safeUrl)
      return
    }
    if (craft?.shell?.openExternal) {
      craft.shell.openExternal(safeUrl)
      return
    }
    if (typeof window !== 'undefined' && window.open)
      window.open(safeUrl, '_blank', 'noopener,noreferrer')
  }
  catch {}
}

export function readEventText(e: unknown): string {
  if (typeof e === 'string')
    return e
  const obj = e as { value?: string, text?: string, target?: { value?: string } } | null
  return String(obj?.value ?? obj?.text ?? obj?.target?.value ?? '')
}

async function apiGet(host: string, path: string, readKey: string, fetcher: typeof fetch = globalThis.fetch): Promise<{ ok: boolean, status: number, body: any }> {
  const res = await fetcher(`${host}${path}`, {
    headers: { Authorization: `Bearer ${readKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json().catch(() => null)
  return { ok: res.ok, status: res.status, body }
}

export function parseUsageMeters(payload: any): StatusUsageMeter[] {
  const list = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload?.meters) ? payload.meters : (Array.isArray(payload?.usage) ? payload.usage : null))
  if (!list)
    return []
  return list.map((m: any) => ({
    label: String(m.label ?? m.name ?? m.meter ?? m.key ?? 'Meter'),
    used: Number(m.used ?? m.current ?? 0) || 0,
    limit: m.limit != null ? Number(m.limit) : null,
  }))
}

export async function verifyAndSaveKey(
  urlInput: string,
  readKey: string,
  name?: string,
  fetcher: typeof fetch = globalThis.fetch,
): Promise<{ profile: StatusProfile, usage: StatusUsageMeter[] }> {
  const host = normalizeStatusHost(urlInput)
  const key = readKey.trim()
  if (!key)
    throw new Error('StatusHQ read key is required (shq_read_...).')
  const check = await apiGet(host, '/api/v1/usage', key, fetcher)
  if (!check.ok) {
    if (check.status === 401)
      throw new Error('StatusHQ rejected that read key.')
    throw new Error(check.body?.error || `Could not reach StatusHQ (HTTP ${check.status}).`)
  }
  return { profile: upsertProfile({ url: host, readKey: key, name }), usage: parseUsageMeters(check.body) }
}

export async function startBrowserConnect(
  urlInput: string,
  appLabel = 'StatusHQ Native',
  fetcher: typeof fetch = globalThis.fetch,
): Promise<StatusConnectSession> {
  const host = normalizeStatusHost(urlInput)
  const res = await fetcher(`${host}/api/cli/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ app: appLabel }),
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json().catch(() => null) as any
  if (!res.ok || !body?.code)
    throw new Error(body?.error || `Connect request failed (HTTP ${res.status}).`)
  const code = String(body.code)
  const confirmCode = body.confirmCode ? String(body.confirmCode) : undefined
  return {
    host,
    code,
    approveUrl: String(body.approveUrl || `${host}/cli/connect?code=${encodeURIComponent(code)}`),
    ...(confirmCode ? { confirmCode } : {}),
  }
}

export async function pollBrowserConnect(
  session: StatusConnectSession,
  fetcher: typeof fetch = globalThis.fetch,
): Promise<{ status: 'pending' | 'approved' | 'expired', profile?: StatusProfile }> {
  const res = await fetcher(`${session.host}/api/cli/connect/${encodeURIComponent(session.code)}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json().catch(() => null) as any
  if (!res.ok)
    return { status: res.status === 404 || res.status === 410 ? 'expired' : 'pending' }
  const readKey = String(body?.readKey || body?.read_key || body?.token || '').trim()
  if (readKey) {
    const profile = upsertProfile({
      url: session.host,
      readKey,
      name: body?.project?.name || body?.teamName || body?.workspaceName || 'StatusHQ',
    })
    return { status: 'approved', profile }
  }
  return { status: body?.status === 'expired' ? 'expired' : 'pending' }
}

export async function fetchStatusDashboard(
  profile: StatusProfile,
  fetcher: typeof fetch = globalThis.fetch,
): Promise<{ monitors: StatusMonitor[], incidents: StatusIncident[], summary: StatusSummary, usage: StatusUsageMeter[], fetchedAt: string }> {
  const [usageRes, monRes] = await Promise.all([
    apiGet(profile.url, '/api/v1/usage', profile.readKey, fetcher),
    apiGet(profile.url, '/api/v1/monitors', profile.readKey, fetcher).catch(() => ({ ok: false, status: 0, body: null })),
  ])
  if (!usageRes.ok)
    throw new Error(usageRes.body?.error || `StatusHQ returned HTTP ${usageRes.status}.`)
  const m = monRes.ok && monRes.body ? monRes.body : {}
  const monitors: StatusMonitor[] = Array.isArray(m.monitors) ? m.monitors : []
  const incidents: StatusIncident[] = Array.isArray(m.incidents) ? m.incidents : []
  const s = m.summary || {}
  return {
    monitors,
    incidents,
    summary: {
      total: Number(s.total ?? monitors.length) || 0,
      up: Number(s.up ?? monitors.filter(x => x.status === 'up').length) || 0,
      degraded: Number(s.degraded ?? 0) || 0,
      down: Number(s.down ?? monitors.filter(x => x.status === 'down').length) || 0,
      avgUptimePercent: s.avgUptimePercent != null ? Number(s.avgUptimePercent) : null,
      avgResponseMs: s.avgResponseMs != null ? Number(s.avgResponseMs) : null,
      openIncidents: Number(s.openIncidents ?? 0) || 0,
    },
    usage: parseUsageMeters(usageRes.body),
    fetchedAt: new Date().toLocaleTimeString(),
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2027-01-01T13:07:00Z` as `Jan 1, 1:07 PM` in local time. Unparseable input comes back as is. */
export function formatIncidentTime(iso: string | null | undefined): string {
  if (!iso)
    return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime()))
    return iso
  const h = d.getHours()
  const minutes = String(d.getMinutes()).padStart(2, '0')
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${h % 12 || 12}:${minutes} ${h < 12 ? 'AM' : 'PM'}`
}

export function countLabel(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

export function formatCount(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000)
    return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

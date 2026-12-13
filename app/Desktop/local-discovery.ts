import type { AgentHandler } from '@stacksjs/desktop-build'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { decryptValue, isEncryptedValue } from '@stacksjs/env'

export type HQServiceId = 'bughq' | 'loghq' | 'analyticshq' | 'commshq' | 'statushq' | 'hqsupport'

export interface ServiceDiscoverySpec {
  service: HQServiceId
  defaultUrl: string
  defaultName: string
  urlKeys: string[]
  readKeyKeys: string[]
  projectKeys?: string[]
  requireProject?: boolean
}

export interface DiscoveredProfile {
  id: string
  name: string
  url: string
  readKey: string
  project?: string
  source: 'saved' | 'stacks' | 'env'
  localPath?: string
  envFile?: string
  updatedAt: string
}

export interface DesktopSettingsState {
  autoScan: boolean
  scanRoots: string[]
  refreshIntervalSec: number
}

export interface DiscoverySnapshot {
  profiles: DiscoveredProfile[]
  activeProfileId: string
  scanRoots: string[]
  autoScan: boolean
  refreshIntervalSec: number
  stacksRegistryPath: string
  stacksRegistryExists: boolean
  scannedAt: string
}

interface SavedProfilesFile {
  activeId: string | null
  profiles: Array<{
    id: string
    name: string
    url: string
    readKey: string
    project?: string
    updatedAt: string
  }>
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'storage',
  'dist',
  '.build',
  '.next',
  '.nuxt',
  '.output',
  'vendor',
  'Pods',
  'DerivedData',
  'hq-worktrees',
  '.cache',
  'tmp',
  '.venv',
  'venv',
  'target',
  'build',
  'out',
])

const GENERIC_APP_NAMES = new Set([
  'stacks',
  'app',
  'my app',
  'my-app',
  'laravel',
  'default',
  'application',
])

const DEFAULT_SCAN_ROOT_SEGMENTS = [
  ['Code'],
  ['Code', 'Apps'],
  ['Projects'],
  ['Developer'],
  ['Sites'],
  ['Workspace'],
  ['src'],
]

export function defaultScanRoots(): string[] {
  const home = homedir()
  const roots: string[] = []
  const seen = new Set<string>()
  for (const segs of DEFAULT_SCAN_ROOT_SEGMENTS) {
    const full = join(home, ...segs)
    if (!existsSync(full))
      continue
    try {
      const real = realpathSync(full)
      if (!statSync(real).isDirectory() || seen.has(real))
        continue
      seen.add(real)
      roots.push(toTildePath(full))
    }
    catch { /* skip inaccessible */ }
  }
  if (roots.length === 0)
    roots.push('~/Code', '~/Code/Apps')
  return roots
}

export function toTildePath(absPath: string): string {
  const home = homedir()
  if (absPath === home)
    return '~'
  if (absPath.startsWith(`${home}/`))
    return `~${absPath.slice(home.length)}`
  return absPath
}

export function expandTildePath(input: string): string {
  const trimmed = input.trim()
  if (!trimmed)
    return ''
  if (trimmed === '~')
    return homedir()
  if (trimmed.startsWith('~/'))
    return join(homedir(), trimmed.slice(2))
  return resolve(trimmed)
}

export function normalizeHostUrl(raw: unknown, fallback: string): string {
  const value = String(raw ?? '').trim().replace(/\/+$/, '')
  if (!value)
    return fallback
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`
  const parsed = new URL(withScheme)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    throw new Error('URL must use http or https.')
  return parsed.origin
}

export function makeProfileId(service: string, url: string, project?: string, name?: string): string {
  const host = url.replace(/^https?:\/\//i, '').replace(/[^\w.-]+/g, '-')
  const slug = (project || name || 'default').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'default'
  return `${service}:${host}:${slug}`
}

function prettifyProjectName(dirName: string, appName?: string): string {
  const cleanedApp = (appName ?? '').trim()
  const dirLower = dirName.toLowerCase()
  if (cleanedApp && (!GENERIC_APP_NAMES.has(cleanedApp.toLowerCase()) || dirLower === cleanedApp.toLowerCase()))
    return cleanedApp
  const known: Record<string, string> = {
    'stacks': 'Stacks',
    'bughq': 'BugHQ',
    'loghq': 'LogHQ',
    'commshq': 'CommsHQ',
    'statushq': 'StatusHQ',
    'analyticshq': 'AnalyticsHQ',
    'mapshq': 'MapsHQ',
    'hq.support': 'HQ.support',
    'soulencelaw': 'Soulence Law',
    'votescape': 'Votescape',
    'smakelo': 'Smakelo',
    'vpn': 'VPN',
    'remote-desk': 'Remote Desk',
  }
  if (known[dirLower])
    return known[dirLower]
  return dirName
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase())
    .trim() || dirName
}

function parseEnvContent(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#'))
      continue
    const match = /^(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line)
    if (!match)
      continue
    const key = match[1]
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('\'') && value.endsWith('\''))) {
      value = value.slice(1, -1)
    }
    else {
      const hashIdx = value.indexOf(' #')
      if (hashIdx >= 0)
        value = value.slice(0, hashIdx).trim()
    }
    out[key] = value
  }
  return out
}

function readEnvFileSafe(filePath: string): Record<string, string> {
  if (!existsSync(filePath))
    return {}
  try {
    return parseEnvContent(readFileSync(filePath, 'utf8'))
  }
  catch {
    return {}
  }
}

function resolveMaybeEncrypted(value: string | undefined, privateKeys: string[]): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed)
    return ''
  if (!isEncryptedValue(trimmed))
    return trimmed
  for (const key of privateKeys) {
    if (!key)
      continue
    try {
      const plain = decryptValue(trimmed, key)
      if (plain)
        return plain.trim()
    }
    catch { /* try next private key */ }
  }
  return ''
}

function collectProjectDirs(scanRoots: string[]): string[] {
  const dirs: string[] = []
  const visitedReal = new Set<string>()

  function walk(dir: string, depth: number): void {
    if (depth > 3 || !existsSync(dir))
      return
    let real: string
    try {
      real = realpathSync(dir)
      if (!statSync(real).isDirectory() || visitedReal.has(real))
        return
      visitedReal.add(real)
    }
    catch {
      return
    }

    let entries: string[]
    try {
      entries = readdirSync(dir)
    }
    catch {
      return
    }

    const hasEnv = entries.includes('.env') || entries.includes('.env.local') || entries.includes('.env.production')
    if (hasEnv)
      dirs.push(dir)

    if (depth >= 3)
      return

    for (const entry of entries) {
      if (entry.startsWith('.') || SKIP_DIRS.has(entry))
        continue
      const child = join(dir, entry)
      try {
        if (statSync(child).isDirectory())
          walk(child, depth + 1)
      }
      catch { /* skip broken symlinks */ }
    }
  }

  for (const rawRoot of scanRoots) {
    const abs = expandTildePath(rawRoot)
    if (abs)
      walk(abs, 0)
  }

  return dirs
}

function extractFromProjectDir(dir: string, spec: ServiceDiscoverySpec): DiscoveredProfile | null {
  const envBase = readEnvFileSafe(join(dir, '.env'))
  const envLocal = readEnvFileSafe(join(dir, '.env.local'))
  const envProd = readEnvFileSafe(join(dir, '.env.production'))
  const envKeys = readEnvFileSafe(join(dir, '.env.keys'))

  const privateKeys = [
    envKeys.DOTENV_PRIVATE_KEY_PRODUCTION,
    envKeys.DOTENV_PRIVATE_KEY,
    envKeys.DOTENV_PRIVATE_KEY_LOCAL,
  ].filter((k): k is string => Boolean(k && k.trim()))

  const layers: Array<{ label: string, values: Record<string, string> }> = [
    { label: '.env.local', values: envLocal },
    { label: '.env', values: envBase },
    { label: '.env.production', values: envProd },
  ]

  let readKey = ''
  let matchedEnvFile = '.env'
  for (const layer of layers) {
    for (const keyName of spec.readKeyKeys) {
      const candidate = resolveMaybeEncrypted(layer.values[keyName], privateKeys)
      if (candidate) {
        readKey = candidate
        matchedEnvFile = layer.label
        break
      }
    }
    if (readKey)
      break
  }
  if (!readKey)
    return null

  let project: string | undefined
  if (spec.projectKeys && spec.projectKeys.length > 0) {
    for (const layer of layers) {
      for (const keyName of spec.projectKeys) {
        const candidate = resolveMaybeEncrypted(layer.values[keyName], privateKeys)
        if (candidate) {
          project = candidate
          break
        }
      }
      if (project)
        break
    }
    if (spec.requireProject && !project)
      return null
  }

  let rawUrl = ''
  for (const layer of layers) {
    for (const keyName of spec.urlKeys) {
      const candidate = resolveMaybeEncrypted(layer.values[keyName], privateKeys)
      if (candidate) {
        rawUrl = candidate
        break
      }
    }
    if (rawUrl)
      break
  }

  let url: string
  try {
    url = normalizeHostUrl(rawUrl, spec.defaultUrl)
  }
  catch {
    url = spec.defaultUrl
  }

  let rawAppName = ''
  for (const layer of layers) {
    const candidate = resolveMaybeEncrypted(layer.values.APP_NAME, privateKeys)
    if (candidate) {
      rawAppName = candidate
      break
    }
  }

  const name = prettifyProjectName(basename(dir), rawAppName)
  const id = makeProfileId(spec.service, url, project, name)
  let updatedAt = new Date().toISOString()
  try {
    updatedAt = statSync(join(dir, matchedEnvFile)).mtime.toISOString()
  }
  catch { /* ignore */ }

  return {
    id,
    name,
    url,
    readKey,
    ...(project ? { project } : {}),
    source: 'env',
    localPath: toTildePath(dir),
    envFile: matchedEnvFile,
    updatedAt,
  }
}

export function scanLocalProjectProfiles(spec: ServiceDiscoverySpec, scanRoots: string[]): DiscoveredProfile[] {
  const dirs = collectProjectDirs(scanRoots)
  const found: DiscoveredProfile[] = []
  for (const dir of dirs) {
    const profile = extractFromProjectDir(dir, spec)
    if (profile)
      found.push(profile)
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

export function readStacksRegistryProfiles(spec: ServiceDiscoverySpec, stacksRegistryPath: string): DiscoveredProfile[] {
  if (!existsSync(stacksRegistryPath))
    return []
  try {
    const parsed = JSON.parse(readFileSync(stacksRegistryPath, 'utf8')) as { profiles?: Array<Record<string, unknown>> }
    if (!Array.isArray(parsed.profiles))
      return []
    const out: DiscoveredProfile[] = []
    for (const row of parsed.profiles) {
      const rowService = String(row.service ?? '').toLowerCase()
      const matchesService = rowService === spec.service
        || (spec.service === 'hqsupport' && (rowService === 'hq.support' || rowService === 'support'))
      if (!matchesService || !row.readKey)
        continue
      try {
        const url = normalizeHostUrl(row.url, spec.defaultUrl)
        const project = row.project ? String(row.project).trim() : undefined
        if (spec.requireProject && !project)
          continue
        const name = String(row.name || project || spec.defaultName).trim()
        out.push({
          id: String(row.id || makeProfileId(spec.service, url, project, name)),
          name,
          url,
          readKey: String(row.readKey).trim(),
          ...(project ? { project } : {}),
          source: 'stacks',
          updatedAt: String(row.updatedAt || new Date().toISOString()),
        })
      }
      catch { /* skip invalid row */ }
    }
    return out
  }
  catch {
    return []
  }
}

function defaultDataDir(service: string): string {
  const fromEnv = process.env.STACKS_DESKTOP_DATA_DIR?.trim()
  if (fromEnv)
    return fromEnv
  const xdg = process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config')
  return join(xdg, 'stacks', 'desktop', service)
}

function defaultStacksRegistryPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config')
  return join(xdg, 'stacks', 'hq-desktop.json')
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
    },
  })
}

export function createNativeDesktopAgentHandler(spec: ServiceDiscoverySpec, options?: {
  dataDir?: string
  stacksRegistryPath?: string
}): AgentHandler {
  const resolveDataDir = (): string => options?.dataDir ?? defaultDataDir(spec.service)
  const stacksRegistryPath = options?.stacksRegistryPath ?? defaultStacksRegistryPath()
  const profilesPath = (): string => join(resolveDataDir(), 'profiles.json')
  const settingsPath = (): string => join(resolveDataDir(), 'desktop-settings.json')

  let cachedEnvProfiles: DiscoveredProfile[] | null = null
  let cachedAt = 0
  const CACHE_TTL_MS = 15_000

  function writeSecureJson(filePath: string, payload: unknown): void {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
    try {
      chmodSync(filePath, 0o600)
    }
    catch { /* ignore */ }
  }

  function readSettings(): DesktopSettingsState {
    const defaults: DesktopSettingsState = {
      autoScan: true,
      scanRoots: defaultScanRoots(),
      refreshIntervalSec: 60,
    }
    if (!existsSync(settingsPath()))
      return defaults
    try {
      const parsed = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Partial<DesktopSettingsState>
      const scanRoots = Array.isArray(parsed.scanRoots) && parsed.scanRoots.length > 0
        ? parsed.scanRoots.map(r => String(r).trim()).filter(Boolean)
        : defaults.scanRoots
      return {
        autoScan: parsed.autoScan !== false,
        scanRoots,
        refreshIntervalSec: typeof parsed.refreshIntervalSec === 'number' && parsed.refreshIntervalSec >= 0
          ? parsed.refreshIntervalSec
          : defaults.refreshIntervalSec,
      }
    }
    catch {
      return defaults
    }
  }

  function sanitizeScanRoot(raw: string): string | null {
    const expanded = expandTildePath(String(raw).trim())
    if (!expanded)
      return null
    const home = homedir().replace(/\/+$/, '')
    const normalized = resolve(expanded)
    // Constrain scan roots strictly inside the user's home directory so a
    // malicious or mistaken setting can never scan /etc, /var, or system dirs.
    if (normalized !== home && !normalized.startsWith(`${home}/`))
      return null
    return toTildePath(normalized)
  }

  function writeSettings(next: Partial<DesktopSettingsState>): DesktopSettingsState {
    const current = readSettings()
    const merged: DesktopSettingsState = {
      autoScan: typeof next.autoScan === 'boolean' ? next.autoScan : current.autoScan,
      scanRoots: Array.isArray(next.scanRoots)
        ? [...new Set(next.scanRoots.map(r => sanitizeScanRoot(String(r))).filter((r): r is string => Boolean(r)))]
        : current.scanRoots,
      refreshIntervalSec: typeof next.refreshIntervalSec === 'number' && next.refreshIntervalSec >= 0
        ? next.refreshIntervalSec
        : current.refreshIntervalSec,
    }
    if (merged.scanRoots.length === 0)
      merged.scanRoots = defaultScanRoots()
    writeSecureJson(settingsPath(), merged)
    cachedEnvProfiles = null
    return merged
  }

  function readSavedStore(): SavedProfilesFile {
    if (!existsSync(profilesPath()))
      return { activeId: null, profiles: [] }
    try {
      const parsed = JSON.parse(readFileSync(profilesPath(), 'utf8')) as Partial<SavedProfilesFile>
      const profiles = Array.isArray(parsed.profiles)
        ? parsed.profiles.filter(p => p && p.id && p.url && p.readKey)
        : []
      return { activeId: parsed.activeId ?? null, profiles }
    }
    catch {
      return { activeId: null, profiles: [] }
    }
  }

  function buildSnapshot(forceRescan = false): DiscoverySnapshot {
    const settings = readSettings()
    const saved = readSavedStore()
    const stacksProfiles = readStacksRegistryProfiles(spec, stacksRegistryPath)

    let envProfiles: DiscoveredProfile[] = []
    if (settings.autoScan || forceRescan) {
      const now = Date.now()
      if (!forceRescan && cachedEnvProfiles && now - cachedAt < CACHE_TTL_MS) {
        envProfiles = cachedEnvProfiles
      }
      else {
        envProfiles = scanLocalProjectProfiles(spec, settings.scanRoots)
        cachedEnvProfiles = envProfiles
        cachedAt = now
      }
    }

    // Merge & deduplicate by (url, project, readKey) so a project in both
    // ~/.config/stacks/hq-desktop.json and ~/Code/Apps/<app>/.env appears once
    // with its localPath attached.
    const merged: DiscoveredProfile[] = []
    const findExisting = (candidate: DiscoveredProfile): DiscoveredProfile | undefined => {
      return merged.find(existing =>
        existing.id === candidate.id
        || (existing.url === candidate.url && existing.readKey === candidate.readKey)
        || (existing.url === candidate.url
          && Boolean(existing.project)
          && existing.project === candidate.project),
      )
    }

    for (const p of saved.profiles) {
      merged.push({ ...p, source: 'saved' })
    }
    for (const p of stacksProfiles) {
      const existing = findExisting(p)
      if (!existing)
        merged.push(p)
    }
    for (const p of envProfiles) {
      const existing = findExisting(p)
      if (existing) {
        if (!existing.localPath && p.localPath)
          existing.localPath = p.localPath
        if (!existing.envFile && p.envFile)
          existing.envFile = p.envFile
      }
      else {
        merged.push(p)
      }
    }

    // Process env fallback
    for (const keyName of spec.readKeyKeys) {
      const readKey = String(process.env[keyName] ?? '').trim()
      if (!readKey)
        continue
      const project = spec.projectKeys?.map(k => String(process.env[k] ?? '').trim()).find(Boolean)
      if (spec.requireProject && !project)
        continue
      const rawUrl = spec.urlKeys.map(k => String(process.env[k] ?? '').trim()).find(Boolean)
      let url = spec.defaultUrl
      try { url = normalizeHostUrl(rawUrl, spec.defaultUrl) } catch {}
      const name = project || spec.defaultName
      const candidate: DiscoveredProfile = {
        id: makeProfileId(spec.service, url, project, name),
        name,
        url,
        readKey,
        ...(project ? { project } : {}),
        source: 'env',
        envFile: 'process.env',
        updatedAt: new Date().toISOString(),
      }
      if (!findExisting(candidate))
        merged.push(candidate)
      break
    }

    const activeProfileId = (saved.activeId && merged.some(p => p.id === saved.activeId))
      ? saved.activeId
      : (merged[0]?.id ?? '')

    return {
      profiles: merged,
      activeProfileId,
      scanRoots: settings.scanRoots,
      autoScan: settings.autoScan,
      refreshIntervalSec: settings.refreshIntervalSec,
      stacksRegistryPath: toTildePath(stacksRegistryPath),
      stacksRegistryExists: existsSync(stacksRegistryPath),
      scannedAt: new Date().toISOString(),
    }
  }

  function isTrustedLoopbackRequest(request: Request): boolean {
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

  return async function handleNativeDesktopAgent(request: Request): Promise<Response> {
    if (!isTrustedLoopbackRequest(request))
      return jsonResponse({ error: 'forbidden' }, 403)

    const url = new URL(request.url)

    if (request.method === 'GET' && url.pathname === '/__desktop/local-projects') {
      return jsonResponse(buildSnapshot(false))
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/local-projects/rescan') {
      return jsonResponse(buildSnapshot(true))
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/local-projects/select') {
      const payload = await request.json().catch(() => null) as { id?: string } | null
      const id = String(payload?.id ?? '').trim()
      if (!id)
        return jsonResponse({ error: 'Profile id is required.' }, 400)
      const snapshot = buildSnapshot(false)
      if (!snapshot.profiles.some(p => p.id === id))
        return jsonResponse({ error: 'Profile not found.' }, 404)
      const saved = readSavedStore()
      saved.activeId = id
      writeSecureJson(profilesPath(), saved)
      return jsonResponse(buildSnapshot(false))
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/local-projects/save') {
      const payload = await request.json().catch(() => null) as {
        url?: string
        readKey?: string
        project?: string
        name?: string
      } | null
      const readKey = String(payload?.readKey ?? '').trim()
      const project = String(payload?.project ?? '').trim() || undefined
      if (!readKey)
        return jsonResponse({ error: 'Read key is required.' }, 400)
      if (spec.requireProject && !project)
        return jsonResponse({ error: 'Project ID is required.' }, 400)
      let host: string
      try {
        host = normalizeHostUrl(payload?.url, spec.defaultUrl)
      }
      catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'Invalid URL.' }, 400)
      }
      const name = String(payload?.name ?? '').trim() || project || spec.defaultName
      const id = makeProfileId(spec.service, host, project, name)
      const saved = readSavedStore()
      const entry = {
        id,
        name,
        url: host,
        readKey,
        ...(project ? { project } : {}),
        updatedAt: new Date().toISOString(),
      }
      const idx = saved.profiles.findIndex(p => p.id === id || (p.url === host && p.readKey === readKey))
      if (idx >= 0)
        saved.profiles[idx] = entry
      else
        saved.profiles.push(entry)
      saved.activeId = entry.id
      writeSecureJson(profilesPath(), saved)
      return jsonResponse({ ok: true, profile: { ...entry, source: 'saved' }, snapshot: buildSnapshot(false) })
    }

    if (request.method === 'DELETE' && url.pathname === '/__desktop/local-projects') {
      const targetId = url.searchParams.get('id')?.trim() || ''
      const saved = readSavedStore()
      if (targetId) {
        saved.profiles = saved.profiles.filter(p => p.id !== targetId)
        if (saved.activeId === targetId)
          saved.activeId = saved.profiles[0]?.id ?? null
        writeSecureJson(profilesPath(), saved)
      }
      return jsonResponse({ ok: true, snapshot: buildSnapshot(false) })
    }

    if (request.method === 'GET' && url.pathname === '/__desktop/settings') {
      return jsonResponse(readSettings())
    }

    if (request.method === 'POST' && url.pathname === '/__desktop/settings') {
      const payload = await request.json().catch(() => null) as Partial<DesktopSettingsState> & { resetRoots?: boolean } | null
      const next = writeSettings({
        ...(typeof payload?.autoScan === 'boolean' ? { autoScan: payload.autoScan } : {}),
        ...(payload?.resetRoots ? { scanRoots: defaultScanRoots() } : (Array.isArray(payload?.scanRoots) ? { scanRoots: payload.scanRoots } : {})),
        ...(typeof payload?.refreshIntervalSec === 'number' ? { refreshIntervalSec: payload.refreshIntervalSec } : {}),
      })
      return jsonResponse({ ok: true, settings: next, snapshot: buildSnapshot(true) })
    }

    return jsonResponse({ error: 'not_found' }, 404)
  }
}

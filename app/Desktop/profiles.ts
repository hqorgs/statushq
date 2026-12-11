import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface StoredProfile {
  id: string
  name: string
  url: string
  readKey: string
  project?: string
  source: 'saved' | 'stacks' | 'env'
  updatedAt: string
}

export interface ProfileSummary {
  id: string
  name: string
  url: string
  project?: string
  keyHint: string
  source: 'saved' | 'stacks' | 'env'
}

export interface DeepLinkIntent {
  tab?: string
  resourceId?: string
  range?: string
  level?: string
  query?: string
  profileId?: string
}

interface ProfileStoreFile {
  activeId: string | null
  profiles: Array<Omit<StoredProfile, 'source'>>
}

export function maskKey(key: string): string {
  if (!key)
    return ''
  if (key.length <= 12)
    return `${key.slice(0, 4)}...`
  return `${key.slice(0, 12)}...${key.slice(-4)}`
}

export function normalizeHost(raw: unknown, defaultUrl: string): string {
  const value = String(raw ?? '').trim().replace(/\/+$/, '')
  if (!value)
    return defaultUrl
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

export function createProfileManager(options: {
  service: string
  defaultUrl: string
  dataDir: string
  env?: Record<string, string | undefined>
  envMapping: { urlKey: string, readKeyKey: string, projectKey?: string, defaultName: string }
  stacksRegistryPath?: string
}) {
  const env = options.env ?? {}
  const storePath = join(options.dataDir, 'profiles.json')
  const legacyPath = join(options.dataDir, 'connection.json')
  const stacksPath = options.stacksRegistryPath ?? join(env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config'), 'stacks', 'hq-desktop.json')

  function readLocalStore(): ProfileStoreFile {
    if (existsSync(storePath)) {
      try {
        const parsed = JSON.parse(readFileSync(storePath, 'utf8')) as Partial<ProfileStoreFile>
        const profiles = Array.isArray(parsed.profiles) ? parsed.profiles.filter(p => p && p.url && p.readKey) : []
        return { activeId: parsed.activeId ?? null, profiles }
      }
      catch { /* ignore corrupt file */ }
    }
    // Migrate legacy single connection.json transparently
    if (existsSync(legacyPath)) {
      try {
        const raw = JSON.parse(readFileSync(legacyPath, 'utf8')) as Record<string, unknown>
        if (raw.url && raw.readKey) {
          const url = normalizeHost(raw.url, options.defaultUrl)
          const project = raw.project ? String(raw.project) : (raw.siteId ? String(raw.siteId) : undefined)
          const name = String(raw.projectName || raw.siteName || raw.appName || project || options.envMapping.defaultName)
          const id = makeProfileId(options.service, url, project, name)
          return {
            activeId: id,
            profiles: [{
              id,
              name,
              url,
              readKey: String(raw.readKey),
              ...(project ? { project } : {}),
              updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
            }],
          }
        }
      }
      catch { /* ignore */ }
    }
    return { activeId: null, profiles: [] }
  }

  function writeLocalStore(data: ProfileStoreFile): void {
    mkdirSync(dirname(storePath), { recursive: true })
    writeFileSync(storePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
    try {
      chmodSync(storePath, 0o600)
    }
    catch { /* ignore */ }
  }

  function readStacksSharedProfiles(): StoredProfile[] {
    if (!existsSync(stacksPath))
      return []
    try {
      const parsed = JSON.parse(readFileSync(stacksPath, 'utf8')) as { profiles?: Array<Record<string, unknown>> }
      if (!Array.isArray(parsed.profiles))
        return []
      const out: StoredProfile[] = []
      for (const row of parsed.profiles) {
        if (row.service !== options.service || !row.readKey)
          continue
        try {
          const url = normalizeHost(row.url, options.defaultUrl)
          const project = row.project ? String(row.project) : undefined
          const name = String(row.name || project || options.envMapping.defaultName)
          out.push({
            id: String(row.id || makeProfileId(options.service, url, project, name)),
            name,
            url,
            readKey: String(row.readKey),
            ...(project ? { project } : {}),
            source: 'stacks',
            updatedAt: String(row.updatedAt || new Date().toISOString()),
          })
        }
        catch { /* skip invalid entry */ }
      }
      return out
    }
    catch {
      return []
    }
  }

  function readEnvProfile(): StoredProfile | null {
    const readKey = String(env[options.envMapping.readKeyKey] ?? '').trim()
    if (!readKey)
      return null
    const project = options.envMapping.projectKey ? String(env[options.envMapping.projectKey] ?? '').trim() : undefined
    if (options.envMapping.projectKey && !project)
      return null
    const url = normalizeHost(env[options.envMapping.urlKey] || options.defaultUrl, options.defaultUrl)
    const name = project || options.envMapping.defaultName
    return {
      id: makeProfileId(options.service, url, project, name),
      name,
      url,
      readKey,
      ...(project ? { project } : {}),
      source: 'env',
      updatedAt: new Date().toISOString(),
    }
  }

  function listProfiles(): { activeId: string | null, profiles: StoredProfile[] } {
    const local = readLocalStore()
    const byId = new Map<string, StoredProfile>()

    for (const p of local.profiles) {
      byId.set(p.id, { ...p, source: 'saved' })
    }
    for (const p of readStacksSharedProfiles()) {
      if (!byId.has(p.id))
        byId.set(p.id, p)
    }
    const envProfile = readEnvProfile()
    if (envProfile && !byId.has(envProfile.id))
      byId.set(envProfile.id, envProfile)

    const profiles = [...byId.values()]
    const activeId = (local.activeId && byId.has(local.activeId))
      ? local.activeId
      : (profiles[0]?.id ?? null)

    return { activeId, profiles }
  }

  function activeProfile(): StoredProfile | null {
    const { activeId, profiles } = listProfiles()
    if (!activeId)
      return null
    return profiles.find(p => p.id === activeId) ?? profiles[0] ?? null
  }

  function saveProfile(input: { name?: string, url: string, readKey: string, project?: string }): StoredProfile {
    const url = normalizeHost(input.url, options.defaultUrl)
    const project = input.project?.trim() || undefined
    const name = input.name?.trim() || project || options.envMapping.defaultName
    const id = makeProfileId(options.service, url, project, name)
    const entry = {
      id,
      name,
      url,
      readKey: input.readKey.trim(),
      ...(project ? { project } : {}),
      updatedAt: new Date().toISOString(),
    }

    const local = readLocalStore()
    const idx = local.profiles.findIndex(p => p.id === id)
    if (idx >= 0)
      local.profiles[idx] = entry
    else
      local.profiles.push(entry)
    local.activeId = id
    writeLocalStore(local)
    return { ...entry, source: 'saved' }
  }

  function selectProfile(idOrProject: string): StoredProfile | null {
    const { profiles } = listProfiles()
    const match = profiles.find(p => p.id === idOrProject || p.project === idOrProject || p.name.toLowerCase() === idOrProject.toLowerCase())
    if (!match)
      return null
    const local = readLocalStore()
    local.activeId = match.id
    writeLocalStore(local)
    return match
  }

  function removeProfile(id?: string): void {
    const local = readLocalStore()
    const targetId = id || local.activeId
    if (!targetId) {
      if (existsSync(legacyPath))
        rmSync(legacyPath, { force: true })
      if (existsSync(storePath))
        rmSync(storePath, { force: true })
      return
    }
    local.profiles = local.profiles.filter(p => p.id !== targetId)
    if (local.activeId === targetId)
      local.activeId = local.profiles[0]?.id ?? null
    writeLocalStore(local)
    if (existsSync(legacyPath))
      rmSync(legacyPath, { force: true })
  }

  function summaries(): { activeId: string | null, profiles: ProfileSummary[] } {
    const { activeId, profiles } = listProfiles()
    return {
      activeId,
      profiles: profiles.map(p => ({
        id: p.id,
        name: p.name,
        url: p.url,
        ...(p.project ? { project: p.project } : {}),
        keyHint: maskKey(p.readKey),
        source: p.source,
      })),
    }
  }

  return {
    listProfiles,
    activeProfile,
    saveProfile,
    selectProfile,
    removeProfile,
    summaries,
    storePath,
  }
}

export function parseDeepLink(rawUrl: string | undefined): DeepLinkIntent | null {
  if (!rawUrl)
    return null
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    const segments = parsed.pathname.split('/').filter(Boolean)
    const intent: DeepLinkIntent = {}

    const profile = parsed.searchParams.get('profile') || parsed.searchParams.get('project') || parsed.searchParams.get('site')
    if (profile)
      intent.profileId = profile
    if (parsed.searchParams.get('range'))
      intent.range = parsed.searchParams.get('range')!
    if (parsed.searchParams.get('level'))
      intent.level = parsed.searchParams.get('level')!
    if (parsed.searchParams.get('q') || parsed.searchParams.get('search'))
      intent.query = parsed.searchParams.get('q') || parsed.searchParams.get('search') || undefined

    if (host && host !== 'open') {
      intent.tab = host
      if (segments[0])
        intent.resourceId = segments[0]
    }
    else if (segments[0]) {
      intent.tab = segments[0]
      if (segments[1])
        intent.resourceId = segments[1]
    }

    return Object.keys(intent).length > 0 ? intent : null
  }
  catch {
    return null
  }
}

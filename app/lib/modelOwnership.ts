import { createHash, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { resolveAuthenticatedTeamId } from '@stacksjs/auth'
import { config } from '@stacksjs/config'
import { db } from '@stacksjs/database'
import { managedStatusHosts, ownsManagedStatusHost } from '../Support/managedStatusHosts'

/** Generate a 256-bit URL-safe CSPRNG secret token (pingToken, metricsToken, unsubscribeToken). */
export function generateSecretToken(): string {
  return randomBytes(32).toString('hex')
}

/** Short SHA-256 version fingerprint for password-hash rotation invalidation. */
export function passwordHashVersion(passwordHash: string | null | undefined): string {
  if (!passwordHash)
    return 'none'
  return createHash('sha256').update(passwordHash).digest('hex').slice(0, 16)
}

function adaptAuthRequest(req: any): { bearerToken: () => string | null, cookies: { get: (name: string) => string | null } } {
  if (req && typeof req.bearerToken === 'function' && req.cookies && typeof req.cookies.get === 'function')
    return req
  const authHeader = String(req?.headers?.get?.('authorization') ?? '')
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() || null : null
  const rawCookie = String(req?.headers?.get?.('cookie') ?? '')
  return {
    bearerToken: () => bearer,
    cookies: {
      get: (name: string) => {
        for (const part of rawCookie.split(';')) {
          const trimmed = part.trim()
          const eq = trimmed.indexOf('=')
          if (eq !== -1 && trimmed.slice(0, eq).trim() === name)
            return trimmed.slice(eq + 1).trim()
        }
        return null
      },
    },
  }
}

async function resolveTeamIdFromOrmReq(req: unknown): Promise<number | null> {
  try {
    return await resolveAuthenticatedTeamId(adaptAuthRequest(req))
  }
  catch {
    return null
  }
}

/**
 * Single-hop ownership resolver for app-defined child tables whose parent table
 * carries `team_id` (monitors, status_pages, status_reports). Queries the parent
 * table directly so app-defined models work without needing to be exported by
 * `@stacksjs/orm`.
 */
export function teamParentOwnership(
  parentTable: 'monitors' | 'status_pages' | 'status_reports',
  field: string,
): { field: string, resolve: (user: unknown, req: unknown) => Promise<number[]> } {
  return {
    field,
    async resolve(user: unknown, req: unknown): Promise<number[]> {
      if (!user)
        return []
      const teamId = await resolveTeamIdFromOrmReq(req)
      if (!teamId)
        return []
      const rows = await db
        .selectFrom(parentTable)
        .where('team_id', '=', teamId)
        .select(['id'])
        .execute() as Array<{ id: number | string }>
      return rows.map(r => Number(r.id))
    },
  }
}

/**
 * Ownership resolver for `Incident`, which can belong to a `Monitor` OR a `Server`.
 * Returns the set of incident IDs belonging to the caller's authenticated team.
 */
export function incidentOwnership(): { field: string, resolve: (user: unknown, req: unknown) => Promise<number[]> } {
  return {
    field: 'id',
    async resolve(user: unknown, req: unknown): Promise<number[]> {
      if (!user)
        return []
      const teamId = await resolveTeamIdFromOrmReq(req)
      if (!teamId)
        return []

      const [monitors, servers] = await Promise.all([
        db.selectFrom('monitors').where('team_id', '=', teamId).select(['id']).execute() as Promise<Array<{ id: number | string }>>,
        db.selectFrom('servers').where('team_id', '=', teamId).select(['id']).execute() as Promise<Array<{ id: number | string }>>,
      ])
      const monitorIds = monitors.map(m => Number(m.id))
      const serverIds = servers.map(s => Number(s.id))
      if (monitorIds.length === 0 && serverIds.length === 0)
        return []

      const ids = new Set<number>()
      if (monitorIds.length > 0) {
        const rows = await db.selectFrom('incidents').where('monitor_id', 'in', monitorIds).select(['id']).execute() as Array<{ id: number | string }>
        for (const r of rows) ids.add(Number(r.id))
      }
      if (serverIds.length > 0) {
        const rows = await db.selectFrom('incidents').where('server_id', 'in', serverIds).select(['id']).execute() as Array<{ id: number | string }>
        for (const r of rows) ids.add(Number(r.id))
      }
      return [...ids]
    },
  }
}

/** Two-hop ownership resolver for `IncidentUpdate` -> `Incident` -> team. */
export function incidentUpdateOwnership(): { field: string, resolve: (user: unknown, req: unknown) => Promise<number[]> } {
  const incidentOwn = incidentOwnership()
  return {
    field: 'incident_id',
    async resolve(user: unknown, req: unknown): Promise<number[]> {
      return incidentOwn.resolve(user, req)
    },
  }
}

/** Two-hop ownership resolver for `CrawledPage` -> `Crawl` -> `Monitor` -> team. */
export function crawledPageOwnership(): { field: string, resolve: (user: unknown, req: unknown) => Promise<number[]> } {
  return {
    field: 'crawl_id',
    async resolve(user: unknown, req: unknown): Promise<number[]> {
      if (!user)
        return []
      const teamId = await resolveTeamIdFromOrmReq(req)
      if (!teamId)
        return []
      const monitors = await db.selectFrom('monitors').where('team_id', '=', teamId).select(['id']).execute() as Array<{ id: number | string }>
      const monitorIds = monitors.map(m => Number(m.id))
      if (monitorIds.length === 0)
        return []
      const crawls = await db.selectFrom('crawls').where('monitor_id', 'in', monitorIds).select(['id']).execute() as Array<{ id: number | string }>
      return crawls.map(c => Number(c.id))
    },
  }
}

const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const RESERVED_DOMAIN_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.statushq.org']

function platformHostnames(): Set<string> {
  const hosts = new Set<string>(['statushq.org', 'www.statushq.org', 'localhost', ...managedStatusHosts.map(managed => managed.hostname)])
  const raw = String(config.app?.url || process.env.APP_URL || '').trim()
  if (raw) {
    try {
      const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
      const host = new URL(normalized).hostname.toLowerCase().replace(/\.+$/, '')
      if (host) {
        hosts.add(host)
        hosts.add(host.startsWith('www.') ? host.slice(4) : `www.${host}`)
      }
    }
    catch {}
  }
  return hosts
}

/**
 * Normalize and validate a custom status-page domain so no tenant can claim the
 * platform's own domain (hijacking `/`), localhost/IP literals, or another
 * status page's already-claimed custom domain.
 */
export async function validateCustomDomain(
  raw: unknown,
  excludeStatusPageId?: number,
): Promise<{ ok: true, domain: string } | { ok: false, error: string }> {
  const trimmed = String(raw ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/\.+$/, '')
  if (!trimmed)
    return { ok: true, domain: '' }

  if (trimmed.length > 253 || isIP(trimmed) || !DOMAIN_LABEL_RE.test(trimmed))
    return { ok: false, error: 'Custom domain must be a valid public hostname (for example, status.example.com).' }

  const reserved = platformHostnames()
  // A managed hostname is reserved for everyone but the page it belongs to.
  if (ownsManagedStatusHost(trimmed, excludeStatusPageId))
    reserved.delete(trimmed)
  if (reserved.has(trimmed) || RESERVED_DOMAIN_SUFFIXES.some(suffix => trimmed.endsWith(suffix)))
    return { ok: false, error: 'That custom domain is reserved and cannot be claimed.' }

  for (const host of reserved) {
    if (host.includes('.') && trimmed.endsWith(`.${host}`))
      return { ok: false, error: 'That custom domain is reserved and cannot be claimed.' }
  }

  let existingQuery = db.selectFrom('status_pages').where('custom_domain', '=', trimmed).select(['id'])
  if (excludeStatusPageId)
    existingQuery = existingQuery.where('id', '!=', excludeStatusPageId)
  const existing = await existingQuery.executeTakeFirst()
  if (existing)
    return { ok: false, error: 'That custom domain is already in use by another status page.' }

  return { ok: true, domain: trimmed }
}

import process from 'node:process'

/**
 * The status hostnames StatusHQ serves itself, each bound to one status page.
 *
 * A hostname goes live once its page id is set in the production environment:
 * the deploy then adds its proxy, DNS plan and certificate (config/cloud.ts),
 * and the hostname answers only with that page (config/server.ts).
 */
export interface ManagedStatusHost {
  hostname: string
  /** The slug of the page the hostname shows. */
  slug: string
  /** The key of its proxy site in config/cloud.ts. */
  site: string
  /** The environment variable holding the page's id. */
  pageIdEnv: string
}

export const managedStatusHosts: readonly ManagedStatusHost[] = [
  { hostname: 'status.hq.support', slug: 'hq-support', site: 'hqSupportStatus', pageIdEnv: 'STATUSHQ_HQ_SUPPORT_PAGE_ID' },
  { hostname: 'status.mapshq.org', slug: 'mapshq', site: 'mapshqStatus', pageIdEnv: 'STATUSHQ_MAPSHQ_PAGE_ID' },
]

export function managedStatusPath(managed: ManagedStatusHost): string {
  return `/status/${managed.slug}`
}

export function managedStatusPageId(managed: ManagedStatusHost): number | undefined {
  const value = process.env[managed.pageIdEnv]
  if (value === undefined || value === '') return undefined
  const id = Number(value)
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(id))
    throw new Error(`${managed.pageIdEnv} must be a positive status page ID.`)
  return id
}

/** The managed hosts whose page is set: the ones a deploy serves. */
export function configuredStatusHosts(): Array<ManagedStatusHost & { pageId: number }> {
  return managedStatusHosts.flatMap((managed) => {
    const pageId = managedStatusPageId(managed)
    return pageId === undefined ? [] : [{ ...managed, pageId }]
  })
}

function managedHost(requestHost: unknown): ManagedStatusHost | undefined {
  const hostname = typeof requestHost === 'string' ? requestHost.split(':')[0]?.toLowerCase() : undefined
  return managedStatusHosts.find(managed => managed.hostname === hostname)
}

/** Whether `pageId` is the page a managed hostname belongs to. */
export function ownsManagedStatusHost(hostname: string, pageId: number | undefined): boolean {
  const managed = managedHost(hostname)
  return managed !== undefined && pageId !== undefined && managedStatusPageId(managed) === pageId
}

export function publicStatusPageSelector(requestHost: unknown, slug: string) {
  const managed = managedHost(requestHost)
  if (!managed) return slug ? { column: 'slug', value: slug } as const : null
  const id = managedStatusPageId(managed)
  return id !== undefined && slug === managed.slug ? { column: 'id', value: id } as const : null
}

export function permitsManagedStatusPage(requestHost: unknown, page: { id?: unknown, custom_domain?: unknown, access_type?: unknown }): boolean {
  const managed = managedHost(requestHost)
  if (!managed) return true
  const pageId = managedStatusPageId(managed)
  return pageId !== undefined
    && Number(page.id) === pageId
    && page.custom_domain === managed.hostname
    && (page.access_type == null || page.access_type === 'public')
}

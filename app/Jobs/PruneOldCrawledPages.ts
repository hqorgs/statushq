import process from 'node:process'
import { db } from '@stacksjs/database'
import { log } from '@stacksjs/logging'
import { Job } from '@stacksjs/queue'

/**
 * Retention window for historical crawl snapshots (`crawls` and `crawled_pages`),
 * in days. Each scheduled crawl stores one row per visited page, so without a
 * retention sweep `crawled_pages` grows into hundreds of thousands of rows and
 * dominates the SQLite database file. The most recent crawl per monitor is
 * always preserved even if it is older than the retention window.
 */
const RETENTION_DAYS = Number(process.env.CRAWL_RETENTION_DAYS) || 30

export default new Job({
  name: 'PruneOldCrawledPages',
  description: 'Delete historical crawls and crawled_pages older than the retention window while preserving each monitor latest crawl',
  queue: 'checks',
  tries: 1,
  timeout: 180,

  async handle() {
    const days = RETENTION_DAYS > 0 ? RETENTION_DAYS : 30
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

    // Preserve the latest crawl per monitor so dashboards never go blank.
    const allCrawls = await db
      .selectFrom('crawls')
      .select(['id', 'monitor_id', 'started_at'])
      .execute() as Array<{ id: number, monitor_id: number | null, started_at: string | null }>

    const latestByMonitor = new Map<number, number>()
    for (const row of allCrawls) {
      if (row.monitor_id == null) continue
      const mid = Number(row.monitor_id)
      const id = Number(row.id)
      if (!Number.isFinite(mid) || !Number.isFinite(id)) continue
      const prev = latestByMonitor.get(mid)
      if (prev === undefined || id > prev)
        latestByMonitor.set(mid, id)
    }

    const keepIds = new Set(latestByMonitor.values())
    const staleIds = allCrawls
      .filter(row => row.started_at && row.started_at < cutoff && !keepIds.has(Number(row.id)))
      .map(row => Number(row.id))
      .filter(Number.isFinite)

    if (staleIds.length === 0)
      return

    // Batch deletes to stay well under SQLite's bind-parameter limit (999).
    const CHUNK = 400
    for (let i = 0; i < staleIds.length; i += CHUNK) {
      const batch = staleIds.slice(i, i + CHUNK)
      await db.deleteFrom('crawled_pages').where('crawl_id', 'in', batch).execute()
      await db.deleteFrom('crawls').where('id', 'in', batch).execute()
    }

    log.debug(`[job] PruneOldCrawledPages: pruned ${staleIds.length} crawls older than ${days}d (before ${cutoff})`)
  },
})

import process from 'node:process'
import { db } from '@stacksjs/database'
import { log } from '@stacksjs/logging'
import { Job } from '@stacksjs/queue'

/**
 * Retention window for agent-pushed host samples, in days. Matches the
 * 90-day history promise PruneOldCheckResults enforces for check_results.
 */
const RETENTION_DAYS = Number(process.env.SERVER_METRIC_SAMPLE_RETENTION_DAYS) || 90
const BATCH_SIZE = 400
const MAX_BATCHES_PER_RUN = 250

/**
 * Runs daily (see app/Scheduler.ts). Deletes samples older than the retention
 * window in bounded ID chunks so SQLite write locks never stall live pushes.
 */
export default new Job({
  name: 'PruneOldServerMetricSamples',
  description: 'Delete agent host samples older than the retention window',
  queue: 'checks',
  tries: 1,
  timeout: 120,

  async handle() {
    const days = RETENTION_DAYS > 0 ? RETENTION_DAYS : 90
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

    let totalDeleted = 0
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
      const rows = await db.selectFrom('server_metric_samples')
        .select(['id'])
        .where('sampled_at', '<', cutoff)
        .limit(BATCH_SIZE)
        .execute() as Array<{ id: number | string }>
      if (rows.length === 0)
        break
      const ids = rows.map(r => Number(r.id))
      await db.deleteFrom('server_metric_samples').where('id', 'in', ids).execute()
      totalDeleted += ids.length
      if (rows.length < BATCH_SIZE)
        break
    }

    log.debug(`[job] PruneOldServerMetricSamples: pruned ${totalDeleted} host sample(s) older than ${days}d (before ${cutoff})`)
  },
})

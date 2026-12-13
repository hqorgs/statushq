import process from 'node:process'
import { db } from '@stacksjs/database'
import { log } from '@stacksjs/logging'
import { Job } from '@stacksjs/queue'

/**
 * Retention window for raw per-check history, in days. The marketing site
 * advertises "90 days of history per monitor" (features/status-pages.stx,
 * ping-monitoring.stx) and the status page renders exactly 90 days of
 * uptime bars - this job is what makes that promise literally true instead
 * of letting `check_results` grow without bound. Overridable per install.
 */
const RETENTION_DAYS = Number(process.env.CHECK_RESULT_RETENTION_DAYS) || 90
const BATCH_SIZE = 400
const MAX_BATCHES_PER_RUN = 250

/**
 * Runs daily (see app/Scheduler.ts). Deletes check results older than the
 * retention window in bounded ID chunks so SQLite write locks never stall
 * live checks or exceed the 999 bind-parameter ceiling.
 */
export default new Job({
  name: 'PruneOldCheckResults',
  description: 'Delete per-check history older than the retention window',
  queue: 'checks',
  tries: 1,
  timeout: 120,

  async handle() {
    const days = RETENTION_DAYS > 0 ? RETENTION_DAYS : 90
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

    let totalDeleted = 0
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
      const rows = await db.selectFrom('check_results')
        .select(['id'])
        .where('checked_at', '<', cutoff)
        .limit(BATCH_SIZE)
        .execute() as Array<{ id: number | string }>
      if (rows.length === 0)
        break
      const ids = rows.map(r => Number(r.id))
      await db.deleteFrom('check_results').where('id', 'in', ids).execute()
      totalDeleted += ids.length
      if (rows.length < BATCH_SIZE)
        break
    }

    log.debug(`[job] PruneOldCheckResults: pruned ${totalDeleted} check result(s) older than ${days}d (before ${cutoff})`)
  },
})

import { defineMigration } from '@stacksjs/database'

/**
 * `jobs.reserved_at` holds a unix time, but migration 34 made it TEXT. Postgres
 * will not compare text with a number, so the worker could neither remove a
 * finished job nor release one whose worker had died: 200,000 finished jobs
 * were still held on 2026-12-24.
 *
 * With the column corrected, the worker releases every job whose owner is gone,
 * and at the restart that ends this deploy that is every job held now. Nearly
 * all of them have finished, and running them again would send their alerts a
 * second time. So the held jobs are set aside first: without an owner, and held
 * for another day, no worker picks them up. They are removed afterwards.
 *
 * SQLite compares the two without complaint and cannot change a column's type,
 * so there is nothing to do there.
 */
export default defineMigration(async ({ db, dialect }) => {
  if (dialect !== 'postgres')
    return

  const columns = await db.unsafe(
    `SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'jobs' AND column_name = 'reserved_at'`,
  ).execute() as unknown as Array<{ data_type: string }>
  if (columns[0]?.data_type !== 'text')
    return

  await db.unsafe(`ALTER TABLE jobs ALTER COLUMN reserved_at TYPE bigint USING NULLIF(reserved_at, '')::numeric::bigint`).execute()
  await db.unsafe(`UPDATE jobs SET reserved_at = reserved_at + 86400, payload = (payload::jsonb - '_queueProcessOwner')::text WHERE reserved_at IS NOT NULL`).execute()
})

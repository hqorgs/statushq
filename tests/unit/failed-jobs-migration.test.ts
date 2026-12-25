import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = '0000000320-add-attempts-to-failed_jobs-table.sql'

/** `failed_jobs` as migration 12 made it, plus the `uuid` production has. */
const BEFORE = `CREATE TABLE "failed_jobs" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT, "connection" TEXT, "queue" TEXT, "payload" TEXT, "exception" TEXT,
  "failed_at" TEXT, "created_at" TEXT not null default CURRENT_TIMESTAMP, "updated_at" TEXT, "uuid" TEXT)`

/** What the Stacks queue worker writes for a job it gives up on (`moveToFailedJobs`). */
const FAILURE = {
  uuid: 'e3b0c442', connection: 'database', queue: 'notifications', payload: '{}', exception: 'discord notification was not accepted',
  attempts: 3, max_attempts: 3, duration_ms: 48, failed_at: '2026-12-25 04:49:06',
}

test('a job the worker gives up on can be recorded, so it leaves the queue', () => {
  const db = new Database(':memory:')
  try {
    db.run(BEFORE)
    const columns = Object.keys(FAILURE)
    const insert = `INSERT INTO failed_jobs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
    expect(() => db.run(insert, Object.values(FAILURE))).toThrow('attempts')

    const sql = readFileSync(join(import.meta.dir, '../../database/migrations', FILE), 'utf8').replace(/^--.*$/gm, '')
    for (const statement of sql.split(';').map(part => part.trim()).filter(Boolean)) db.run(statement)

    db.run(insert, Object.values(FAILURE))
    expect(db.query(`SELECT ${columns.join(', ')} FROM failed_jobs`).get()).toEqual(FAILURE)
  }
  finally {
    db.close()
  }
})

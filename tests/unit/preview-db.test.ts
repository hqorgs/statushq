import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('deployment preview only migrates example SQLite and preserves release SQL even on failure', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'statushq-preview-'))
  const script = resolve(import.meta.dir, '../../scripts/prepare-preview-db.sh')
  const sql = join(cwd, 'database/migrations')
  const run = (code = 0) => Bun.spawnSync(['bash', script], {
    cwd,
    env: { GITHUB_ACTIONS: 'true', TMPDIR: cwd, PATH: `${cwd}:/usr/bin:/bin`, CODE: String(code) },
  })
  try {
    mkdirSync(sql, { recursive: true })
    writeFileSync(join(sql, 'schema.sql'), 'original')
    writeFileSync(join(cwd, 'bun'), `#!/bin/sh
set -e
test "$*" = "buddy migrate"
test "$DB_CONNECTION" = sqlite
echo changed > database/migrations/schema.sql
touch database/migrations/generated.sql
exit "$CODE"
`, { mode: 0o755 })
    writeFileSync(join(cwd, '.env.example'), 'DB_CONNECTION=sqlite\n')
    writeFileSync(join(cwd, '.env'), 'DB_CONNECTION=postgres\n')
    expect(run().exitCode).toBe(1)
    writeFileSync(join(cwd, '.env'), 'DB_CONNECTION=sqlite\n')
    for (const code of [0, 42]) {
      expect(run(code).exitCode).toBe(code)
      expect(readdirSync(sql)).toEqual(['schema.sql'])
      expect(readFileSync(join(sql, 'schema.sql'), 'utf8')).toBe('original')
    }
  }
  finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

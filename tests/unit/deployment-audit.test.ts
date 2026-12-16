import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('deployment rejects an empty Buddy audit even with no pending rows', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'statushq-audit-'))
  try {
    const cliDir = join(cwd, 'node_modules/@stacksjs/buddy/dist')
    mkdirSync(cliDir, { recursive: true })
    const audit = {
      supported: true,
      dialect: 'postgres',
      dir: join(cwd, 'database/migrations/postgres'),
      entries: [],
      gated: [],
      orphans: [{ migration: '001.sql' }],
    }
    writeFileSync(join(cliDir, 'cli.js'), `console.log(JSON.stringify(${JSON.stringify(audit)}, null, 2))`)
    const result = Bun.spawnSync(['bun', resolve(import.meta.dir, '../../scripts/check-migrations.ts')], { cwd })
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toContain('no migrations were audited')
  }
  finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

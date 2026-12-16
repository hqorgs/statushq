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
    const run = () => Bun.spawnSync(['bun', resolve(import.meta.dir, '../../scripts/check-migrations.ts')], { cwd })
    const result = run()
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toContain('no migrations were audited')

    const cli = join(cliDir, 'cli.js')
    const populated = { ...audit, entries: [{ file: '001.sql', status: 'applied' }], orphans: [] }
    writeFileSync(cli, `console.log(JSON.stringify(${JSON.stringify(populated)}, null, 2))`)
    expect(run().stderr.toString()).toContain('expected the shared SQL history')
    writeFileSync(cli, `const report = ${JSON.stringify(populated)}
      report.dir = process.env.DB_MIGRATIONS_PATH
      console.log(JSON.stringify(report, null, 2))`)
    expect(run().exitCode).toBe(0)
  }
  finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

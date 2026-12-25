import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { validateActionPayload } from '@stacksjs/router/action-validation'
import { db } from '@stacksjs/database'
import { checkInput } from '../../app/Support/actionInput'

// Each feature file keeps its fixtures under its own team ids.
const MY_TEAM = 90611
const OTHER_TEAM = 90612

async function serverFor(team: number, name: string): Promise<number> {
  await db.insertInto('servers').values({
    team_id: team,
    name,
    metrics_token: `team-server-validator-${name}`,
    cpu_threshold: 90,
    ram_threshold: 90,
    disk_threshold: 85,
    metrics_window_seconds: 300,
    status: 'unknown',
  } as never).execute()
  const row = await db.selectFrom('servers').where('metrics_token', '=', `team-server-validator-${name}`).select(['id']).executeTakeFirst()
  return Number(row!.id)
}

describe('TeamServer validator', () => {
  let mine: number
  let theirs: number

  beforeAll(async () => {
    mine = await serverFor(MY_TEAM, 'mine')
    theirs = await serverFor(OTHER_TEAM, 'theirs')
  })

  afterAll(async () => {
    await db.deleteFrom('servers').where('team_id', 'in', [MY_TEAM, OTHER_TEAM]).execute()
  })

  const rule = { server_id: `TeamServer:${MY_TEAM}` }

  test('a server in the team passes and comes back as its id number', async () => {
    const result = await validateActionPayload({ server_id: String(mine) }, rule as never)
    expect(result.valid).toBe(true)
    expect(result.validated.server_id).toBe(mine)
  })

  test('another team\'s server is refused, so it cannot be attached across teams', async () => {
    const result = await validateActionPayload({ server_id: theirs }, rule as never)
    expect(result.valid).toBe(false)
    expect(result.errors.server_id).toEqual(['server_id must name a server in your team'])
  })

  test('ids that are not ids are refused without a lookup', async () => {
    for (const server_id of ['abc', '0', '-3', '1.5'])
      expect((await validateActionPayload({ server_id }, rule as never)).valid).toBe(false)
  })

  test('an omitted server is left to the action', async () => {
    expect((await validateActionPayload({}, rule as never)).valid).toBe(true)
  })

  test('a missing team argument is a programming error and throws, never a 422', async () => {
    await expect(checkInput({ server_id: mine }, { server_id: 'TeamServer' })).rejects.toThrow('TeamServer needs the team id')
  })

  test('the positive-integer alias resolves to PositiveId', async () => {
    expect((await checkInput({ n: '30' }, { n: 'positive-integer' }))).toEqual({ ok: true, value: { n: 30 } })
    expect((await checkInput({ n: '0' }, { n: { validator: 'positive-integer', message: 'n must be a positive integer' } }))).toEqual({ ok: false, field: 'n', message: 'n must be a positive integer' })
  })
})

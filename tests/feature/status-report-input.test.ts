import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Auth } from '@stacksjs/auth'
import { db } from '@stacksjs/database'
import CreateStatusReportUpdateAction from '../../app/Actions/StatusPages/CreateStatusReportUpdateAction'
import DashboardCreateStatusReportAction from '../../app/Actions/StatusPages/DashboardCreateStatusReportAction'
import DashboardPostReportUpdateAction from '../../app/Actions/StatusPages/DashboardPostReportUpdateAction'

// See monitor-crud.test.ts's TEAM_ID comment: each feature test file
// isolates its fixtures under its own seed.
const SEED = 90614
const OWNER_EMAIL = `status-report-input-${SEED}@example.com`

// The three status report forms check `status` with the IncidentStatus
// validator instead of three copies of the same list. These pin the answers
// they gave before the move, and pass on the old inline checks too.
describe('status report status input', () => {
  let teamId: number
  let userId: number
  let token: string
  let reportId: number

  function fakeRequest(fields: Record<string, string | undefined>, tok?: string) {
    return { get: (key: string) => fields[key], bearerToken: () => tok, cookies: { get: () => undefined } } as any
  }

  async function updateCount(): Promise<number> {
    const rows = await db.selectFrom('status_report_updates').where('status_report_id', '=', reportId).selectAll().execute()
    return rows.length
  }

  beforeAll(async () => {
    await db.insertInto('teams').values({ name: `Status Report Input ${SEED}` }).execute()
    teamId = Number((await db.selectFrom('teams').where('name', '=', `Status Report Input ${SEED}`).select(['id']).executeTakeFirst())!.id)
    await db.insertInto('users').values({ name: 'Status Report Input', email: OWNER_EMAIL, password: 'x'.repeat(10) }).execute()
    userId = Number((await db.selectFrom('users').where('email', '=', OWNER_EMAIL).select(['id']).executeTakeFirst())!.id)
    await db.insertInto('team_members').values({ team_id: teamId, user_id: userId, role: 'owner', status: 'active', invited_email: OWNER_EMAIL }).execute()
    token = String((await Auth.loginUsingId(userId, { withRefreshToken: false }))!.token)
    await db.insertInto('status_reports').values({ team_id: teamId, title: `Input report ${SEED}`, status: 'investigating', started_at: new Date().toISOString() } as never).execute()
    reportId = Number((await db.selectFrom('status_reports').where('title', '=', `Input report ${SEED}`).select(['id']).executeTakeFirst())!.id)
  })

  afterAll(async () => {
    await db.deleteFrom('status_report_updates').where('status_report_id', '=', reportId).execute()
    await db.deleteFrom('status_reports').where('team_id', '=', teamId).execute()
    await db.deleteFrom('oauth_access_tokens').where('user_id', '=', userId).execute()
    await db.deleteFrom('team_members').where('team_id', '=', teamId).execute()
    await db.deleteFrom('teams').where('id', '=', teamId).execute()
    await db.deleteFrom('users').where('id', '=', userId).execute()
  })

  test('the API refuses an unknown or blank status with 422, naming it', async () => {
    for (const status of ['down', 'Resolved', '']) {
      const res = await CreateStatusReportUpdateAction.handle(fakeRequest({ status_report_id: String(reportId), message: 'Still looking.', status }, token))
      expect(res.status).toBe(422)
      expect(await res.json()).toEqual({ error: `invalid status '${status}'` })
    }
    expect(await updateCount()).toBe(0)
  })

  test('the API checks the report id and message before the status', async () => {
    const noId = await CreateStatusReportUpdateAction.handle(fakeRequest({ message: 'x', status: 'down' }, token))
    expect(await noId.json()).toEqual({ error: 'status_report_id is required' })
    const noMessage = await CreateStatusReportUpdateAction.handle(fakeRequest({ status_report_id: String(reportId), status: 'down' }, token))
    expect(await noMessage.json()).toEqual({ error: 'message is required' })
  })

  test('the dashboard update form redirects with error=update on a bad status', async () => {
    for (const status of ['down', '']) {
      const res = await DashboardPostReportUpdateAction.handle(fakeRequest({ id: String(reportId), message: 'Looking.', status }, token))
      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe(`/dashboard/status-reports/${reportId}?error=update`)
    }
    expect(await updateCount()).toBe(0)
  })

  test('the dashboard update form still refuses a foreign report before the status', async () => {
    const res = await DashboardPostReportUpdateAction.handle(fakeRequest({ id: '999999999', message: 'x', status: 'down' }, token))
    expect(res.status).toBe(403)
  })

  test('the dashboard create form redirects with error=status on a bad status', async () => {
    for (const status of ['down', '']) {
      const res = await DashboardCreateStatusReportAction.handle(fakeRequest({ title: `Bad status ${SEED}`, status }, token))
      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe('/dashboard/status-reports?error=status')
    }
    const created = await db.selectFrom('status_reports').where('title', '=', `Bad status ${SEED}`).selectAll().execute()
    expect(created).toHaveLength(0)
  })

  test('the dashboard create form defaults an omitted status to investigating', async () => {
    const res = await DashboardCreateStatusReportAction.handle(fakeRequest({ title: `Default status ${SEED}` }, token))
    expect(res.status).toBe(302)
    const row = await db.selectFrom('status_reports').where('title', '=', `Default status ${SEED}`).select(['status']).executeTakeFirst()
    expect(row?.status).toBe('investigating')
  })
})

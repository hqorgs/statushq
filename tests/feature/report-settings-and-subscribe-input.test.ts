import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Auth } from '@stacksjs/auth'
import { db } from '@stacksjs/database'
import SubscribeAction from '../../app/Actions/StatusPages/SubscribeAction'
import DashboardUpdateReportSettingsAction from '../../app/Actions/Teams/DashboardUpdateReportSettingsAction'

// See monitor-crud.test.ts's TEAM_ID comment: each feature test file
// isolates its fixtures under its own seed.
const SEED = 90613
const OWNER_EMAIL = `report-settings-owner-${SEED}@example.com`

// The report settings and subscribe forms now check their input with the
// ReportFrequency, ReportRecipients and ContactEmail validators. These pin
// what callers saw before that move, and pass on the old inline checks too.
describe('report settings and status page subscribe input', () => {
  let teamId: number
  let userId: number
  let token: string

  function fakeRequest(fields: Record<string, string | undefined>, tok?: string) {
    return {
      get: (key: string) => fields[key],
      bearerToken: () => tok,
      cookies: { get: () => undefined },
      headers: new Headers(),
    } as any
  }

  async function savedSettings() {
    return db.selectFrom('teams').where('id', '=', teamId).select(['report_frequency', 'report_recipients'] as never).executeTakeFirst() as Promise<{ report_frequency: string | null, report_recipients: string | null }>
  }

  beforeAll(async () => {
    await db.insertInto('teams').values({ name: `Report Settings Team ${SEED}` }).execute()
    teamId = Number((await db.selectFrom('teams').where('name', '=', `Report Settings Team ${SEED}`).select(['id']).executeTakeFirst())!.id)
    await db.insertInto('users').values({ name: 'Report Settings Owner', email: OWNER_EMAIL, password: 'x'.repeat(10) }).execute()
    userId = Number((await db.selectFrom('users').where('email', '=', OWNER_EMAIL).select(['id']).executeTakeFirst())!.id)
    await db.insertInto('team_members').values({ team_id: teamId, user_id: userId, role: 'owner', status: 'active', invited_email: OWNER_EMAIL }).execute()
    token = String((await Auth.loginUsingId(userId, { withRefreshToken: false }))!.token)
  })

  afterAll(async () => {
    await db.deleteFrom('oauth_access_tokens').where('user_id', '=', userId).execute()
    await db.deleteFrom('team_members').where('team_id', '=', teamId).execute()
    await db.deleteFrom('teams').where('id', '=', teamId).execute()
    await db.deleteFrom('users').where('id', '=', userId).execute()
  })

  test('valid settings save the frequency lowercased and the recipients as typed', async () => {
    const res = await DashboardUpdateReportSettingsAction.handle(fakeRequest({ report_frequency: ' Weekly ', report_recipients: ' Ops@Example.com , b@example.org ' }, token))
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe(`/dashboard/settings/team?team_id=${teamId}&saved=1`)
    const saved = await savedSettings()
    expect(saved.report_frequency).toBe('weekly')
    expect(saved.report_recipients).toBe('Ops@Example.com, b@example.org')
  })

  test('omitted fields turn the report off and clear the list', async () => {
    const res = await DashboardUpdateReportSettingsAction.handle(fakeRequest({}, token))
    expect(res.headers.get('Location')).toBe(`/dashboard/settings/team?team_id=${teamId}&saved=1`)
    const saved = await savedSettings()
    expect(saved.report_frequency).toBe('none')
    expect(saved.report_recipients ?? null).toBeNull()
  })

  test('a bad frequency, a bad address or too many addresses redirect with invalid_report_settings', async () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `r${i}@example.com`).join(',')
    for (const fields of [
      { report_frequency: 'daily' },
      { report_frequency: 'weekly', report_recipients: 'ok@example.com, nope' },
      { report_frequency: 'weekly', report_recipients: eleven },
    ]) {
      const res = await DashboardUpdateReportSettingsAction.handle(fakeRequest(fields, token))
      expect(res.status).toBe(302)
      expect(res.headers.get('Location')).toBe(`/dashboard/settings/team?team_id=${teamId}&error=invalid_report_settings`)
    }
    expect((await savedSettings()).report_frequency).toBe('none')
  })

  test('a signed-out caller is refused before any input check', async () => {
    const res = await DashboardUpdateReportSettingsAction.handle(fakeRequest({ report_frequency: 'daily' }))
    expect(res.status).toBe(401)
  })

  test('subscribe refuses a missing or malformed email with 422 before looking up the page', async () => {
    for (const email of [undefined, '', 'nope', 'a@b']) {
      const res = await SubscribeAction.handle(fakeRequest({ slug: `no-such-page-${SEED}`, email })) as Response
      expect(res.status).toBe(422)
      expect(await res.json()).toEqual({ success: false, message: 'A valid email address is required' })
    }
  })

  test('a valid email gets past the check to the page lookup', async () => {
    const res = await SubscribeAction.handle(fakeRequest({ slug: `no-such-page-${SEED}`, email: ' Someone@Example.com ' })) as Response
    expect(res.status).toBe(404)
  })
})

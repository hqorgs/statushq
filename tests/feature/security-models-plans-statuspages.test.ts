import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Auth } from '@stacksjs/auth'
import { awaitConfig, config } from '@stacksjs/config'
import { db } from '@stacksjs/database'
import { CaptureEmailDriver } from '@stacksjs/email/drivers/capture'
import { makeHash } from '@stacksjs/security'
import { featureTest } from '@stacksjs/testing'
import { planForTeam } from '../../config/plans'
import CreateMonitorAction from '../../app/Actions/Monitors/CreateMonitorAction'
import UpdateMonitorAction from '../../app/Actions/Monitors/UpdateMonitorAction'
import SubscribeAction from '../../app/Actions/StatusPages/SubscribeAction'
import UnlockStatusPageAction from '../../app/Actions/StatusPages/UnlockStatusPageAction'
import { validateCustomDomain } from '../../app/lib/modelOwnership'
import HeartbeatMonitor from '../../app/Models/HeartbeatMonitor'
import Monitor from '../../app/Models/Monitor'
import StatusPage from '../../app/Models/StatusPage'
import StatusPageSubscriber from '../../app/Models/StatusPageSubscriber'
import { isStatusPageAccessGranted } from '../../app/Support/statusPageAccess'

const SEED = 91802

describe('model scoping, plan status enforcement, custom domains, and status page access', () => {
  let teamA = 0
  let teamB = 0
  let userA = 0
  let userB = 0
  let tokenA = ''
  let monitorA = 0
  let monitorB = 0
  let hbA = 0
  let hbB = 0
  let pageId = 0

  beforeAll(async () => {
    await awaitConfig()
    ;(config.email as { default: string }).default = 'capture'

    await db.insertInto('teams').values({ name: `ModelScope A ${SEED}` }).execute()
    await db.insertInto('teams').values({ name: `ModelScope B ${SEED}` }).execute()
    teamA = Number((await db.selectFrom('teams').where('name', '=', `ModelScope A ${SEED}`).select(['id']).executeTakeFirst())!.id)
    teamB = Number((await db.selectFrom('teams').where('name', '=', `ModelScope B ${SEED}`).select(['id']).executeTakeFirst())!.id)

    await db.insertInto('users').values({ name: 'ScopeA', email: `ms-a-${SEED}@example.com`, password: 'x'.repeat(10) }).execute()
    await db.insertInto('users').values({ name: 'ScopeB', email: `ms-b-${SEED}@example.com`, password: 'x'.repeat(10) }).execute()
    userA = Number((await db.selectFrom('users').where('email', '=', `ms-a-${SEED}@example.com`).select(['id']).executeTakeFirst())!.id)
    userB = Number((await db.selectFrom('users').where('email', '=', `ms-b-${SEED}@example.com`).select(['id']).executeTakeFirst())!.id)

    await db.insertInto('team_members').values({ team_id: teamA, user_id: userA, role: 'owner', status: 'active', invited_email: `ms-a-${SEED}@example.com` }).execute()
    await db.insertInto('team_members').values({ team_id: teamB, user_id: userB, role: 'owner', status: 'active', invited_email: `ms-b-${SEED}@example.com` }).execute()
    tokenA = String((await Auth.loginUsingId(userA, { withRefreshToken: false }))!.token)

    const mA = await Monitor.create({ teamId: teamA, name: 'Mon A', url: 'https://a.example.com', type: 'cron', checkIntervalSeconds: 300, status: 'unknown' })
    const mB = await Monitor.create({ teamId: teamB, name: 'Mon B', url: 'https://b.example.com', type: 'cron', checkIntervalSeconds: 300, status: 'unknown' })
    monitorA = mA.id
    monitorB = mB.id

    const hA = await HeartbeatMonitor.create({ monitor_id: monitorA, pingToken: `secret-a-${SEED}`, expectedIntervalSeconds: 300, graceSeconds: 60 })
    const hB = await HeartbeatMonitor.create({ monitor_id: monitorB, pingToken: `secret-b-${SEED}`, expectedIntervalSeconds: 300, graceSeconds: 60 })
    hbA = hA.id
    hbB = hB.id

    const hash = await makeHash('correct-horse-battery')
    const page = await StatusPage.create({
      teamId: teamA,
      slug: `gated-${SEED}`,
      title: `<b>Status ${SEED}</b>`,
      isPublic: true,
      accessType: 'password',
    })
    pageId = page.id
    await db.updateTable('status_pages').set({ password_hash: hash } as never).where('id', '=', pageId).execute()
  })

  afterAll(async () => {
    await db.deleteFrom('status_page_subscribers').where('status_page_id', '=', pageId).execute()
    await db.deleteFrom('status_pages').where('id', '=', pageId).execute()
    await db.deleteFrom('heartbeat_monitors').where('id', 'in', [hbA, hbB]).execute()
    await db.deleteFrom('monitors').where('id', 'in', [monitorA, monitorB]).execute()
    await db.deleteFrom('subscriptions').where('user_id', 'in', [userA, userB]).execute()
    await db.deleteFrom('oauth_access_tokens').where('user_id', 'in', [userA, userB]).execute()
    await db.deleteFrom('team_members').where('team_id', 'in', [teamA, teamB]).execute()
    await db.deleteFrom('teams').where('id', 'in', [teamA, teamB]).execute()
    await db.deleteFrom('users').where('id', 'in', [userA, userB]).execute()
  })

  test('planForTeam denies Pro limits when subscription is canceled or incomplete', async () => {
    const prevKey = process.env.STRIPE_SECRET_KEY
    process.env.STRIPE_SECRET_KEY = 'sk_test_plan_status_guard'
    try {
      await db.insertInto('subscriptions').values({
        user_id: userA,
        type: 'default',
        plan: 'pro',
        provider_id: `sub_canceled_${SEED}`,
        provider_status: 'canceled',
        provider_type: 'stripe',
        quantity: 1,
      } as never).execute()

      const canceled = await planForTeam(teamA)
      expect(canceled.plan).toBe('free')
      expect(canceled.limits.checkIntervalFloorSeconds).toBe(300)

      await db.updateTable('subscriptions').set({ provider_status: 'active' } as never).where('provider_id', '=', `sub_canceled_${SEED}`).execute()
      const active = await planForTeam(teamA)
      expect(active.plan).toBe('pro')
      expect(active.limits.checkIntervalFloorSeconds).toBe(30)

      await db.updateTable('subscriptions').set({ provider_status: 'past_due' } as never).where('provider_id', '=', `sub_canceled_${SEED}`).execute()
      expect((await planForTeam(teamA)).plan).toBe('free')
    }
    finally {
      if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY
      else process.env.STRIPE_SECRET_KEY = prevKey
    }
  })

  test('CreateMonitorAction rejects NaN interval and UpdateMonitorAction enforces plan floor', async () => {
    const prevKey = process.env.STRIPE_SECRET_KEY
    process.env.STRIPE_SECRET_KEY = 'sk_test_plan_status_guard'
    try {
      const fakeReq = (fields: Record<string, unknown>) => ({
        get: (k: string) => fields[k],
        bearerToken: () => tokenA,
        cookies: { get: () => undefined },
      }) as any

      const nanRes = await CreateMonitorAction.handle(fakeReq({
        name: 'NaN Interval',
        url: 'https://example.com',
        type: 'uptime',
        check_interval_seconds: 'not-a-number',
      }))
      expect(nanRes.status).toBe(422)

      // Team A is on Free (floor 300s) after past_due above.
      const bypassRes = await UpdateMonitorAction.handle(fakeReq({
        id: String(monitorA),
        check_interval_seconds: 10,
      }))
      expect(bypassRes.status).toBe(402)
    }
    finally {
      if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY
      else process.env.STRIPE_SECRET_KEY = prevKey
    }
  })

  test('validateCustomDomain rejects platform hosts, localhost, IPs, and duplicates', async () => {
    expect((await validateCustomDomain('statushq.org')).ok).toBe(false)
    expect((await validateCustomDomain('sub.statushq.org')).ok).toBe(false)
    expect((await validateCustomDomain('localhost')).ok).toBe(false)
    expect((await validateCustomDomain('169.254.169.254')).ok).toBe(false)
    expect((await validateCustomDomain('status.acme.example')).ok).toBe(true)

    // A managed hostname can be saved only by the page it is bound to.
    const previous = process.env.STATUSHQ_MAPSHQ_PAGE_ID
    process.env.STATUSHQ_MAPSHQ_PAGE_ID = '4242'
    try {
      expect(await validateCustomDomain('status.mapshq.org', 4242)).toEqual({ ok: true, domain: 'status.mapshq.org' })
      expect((await validateCustomDomain('status.mapshq.org', 4243)).ok).toBe(false)
      expect((await validateCustomDomain('status.mapshq.org')).ok).toBe(false)
      expect((await validateCustomDomain('sub.status.mapshq.org', 4243)).ok).toBe(false)
    }
    finally {
      if (previous === undefined) delete process.env.STATUSHQ_MAPSHQ_PAGE_ID
      else process.env.STATUSHQ_MAPSHQ_PAGE_ID = previous
    }
  })

  test('heartbeat-monitors API scopes by parent Monitor team and hides ping_token', async () => {
    const res = await featureTest()
      .withHeaders({ Authorization: `Bearer ${tokenA}` })
      .get('/api/heartbeat-monitors?per_page=100')
    expect(res.status).toBe(200)
    const body = await res.json<{ data: Array<Record<string, unknown>> }>()
    const ids = body.data.map(r => Number(r.id))
    expect(ids).toContain(hbA)
    expect(ids).not.toContain(hbB)
    for (const row of body.data) {
      expect(row.ping_token).toBeUndefined()
      expect(row.pingToken).toBeUndefined()
    }
  })

  test('status-pages API hides password_hash', async () => {
    const res = await featureTest()
      .withHeaders({ Authorization: `Bearer ${tokenA}` })
      .get(`/api/status-pages/${pageId}`)
    expect(res.status).toBe(200)
    const body = await res.json<{ data: Record<string, unknown> }>()
    expect(body.data.password_hash).toBeUndefined()
    expect(body.data.passwordHash).toBeUndefined()
  })

  test('SubscribeAction blocks gated status pages without unlock cookie, then generates token and escapes HTML once unlocked', async () => {
    CaptureEmailDriver.clear()
    const denied = await SubscribeAction.handle({
      get: (k: string) => ({ slug: `gated-${SEED}`, email: `sub-${SEED}@example.com` } as Record<string, string>)[k],
      headers: new Headers(),
    } as any)
    expect(denied instanceof Response ? denied.status : 200).toBe(404)

    // Unlock with password
    const unlockRes = await UnlockStatusPageAction.handle({
      get: (k: string) => ({ slug: `gated-${SEED}`, password: 'correct-horse-battery' } as Record<string, string>)[k],
    } as any)
    expect(unlockRes.status).toBe(302)
    const setCookie = unlockRes.headers.get('set-cookie') || ''
    const cookiePair = setCookie.split(';')[0]!
    const rawCookieVal = cookiePair.slice(cookiePair.indexOf('=') + 1)

    // Subscribe using unlock cookie
    const ok = await SubscribeAction.handle({
      get: (k: string) => ({ slug: `gated-${SEED}`, email: `sub-${SEED}@example.com` } as Record<string, string>)[k],
      headers: new Headers({ cookie: cookiePair }),
    } as any)
    expect((ok as { success: boolean }).success).toBe(true)

    const sub = await StatusPageSubscriber.where('status_page_id', pageId).where('email', `sub-${SEED}@example.com`).first()
    expect(sub?.unsubscribe_token).toBeTruthy()
    expect(String(sub?.unsubscribe_token).length).toBeGreaterThanOrEqual(32)

    const sent = CaptureEmailDriver.all()
    expect(sent).toHaveLength(1)
    expect(String(sent[0]!.html)).toContain('&lt;b&gt;Status')
    expect(String(sent[0]!.html)).toMatch(/https?:\/\/.+\/status\/gated-/)

    // Rotating the password invalidates the old unlock cookie
    const newHash = await makeHash('brand-new-password')
    const stillValid = await isStatusPageAccessGranted({
      accessType: 'password',
      statusPageId: pageId,
      passwordHash: newHash,
      unlockCookie: rawCookieVal,
    })
    expect(stillValid).toBe(false)
  })
})

import { Buffer } from 'node:buffer'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { db } from '@stacksjs/database'
import SsoCallbackAction from '../../app/Actions/Auth/SsoCallbackAction'
import SsoRedirectAction from '../../app/Actions/Auth/SsoRedirectAction'

/**
 * Single sign-on started from the `buddy hq:connect` approve page comes back
 * to it.
 *
 * Password, two-factor and passkey sign-in already did. Google and GitHub
 * leave the site and return through the callback, which landed on the
 * dashboard whatever the sign-in page had been asked, so the person who chose
 * the most convenient button was the one whose terminal timed out.
 *
 * The two actions are called directly rather than through the router: the
 * sign-on routes allow ten requests a minute each, and sso-social-login.test.ts
 * spends exactly ten on the start leg in the same process.
 */

const APPROVE = '/cli/connect?code=T-7-D_wNoBcWEsXJYgHokh4DB4GtngYPGzdFVM11amk'
const EMAIL = 'sso-connect-return-55173@example.com'

interface FakeRequest {
  get: (key: string) => unknown
  headers: Headers
}

function fakeRequest(params: Record<string, string>, cookie = ''): FakeRequest {
  const headers = new Headers({ Host: 'localhost' })
  if (cookie)
    headers.set('cookie', cookie)
  return { get: key => params[key], headers }
}

const handle = (action: unknown, request: FakeRequest): Promise<Response> =>
  (action as { handle: (request: FakeRequest) => Promise<Response> }).handle(request)

function flowOf(response: Response): { cookie: string, state: string, next?: string } {
  const setCookie = response.headers.get('Set-Cookie') ?? ''
  const pair = setCookie.split(';')[0] ?? ''
  const payload = pair.slice(pair.indexOf('=') + 1).split('.')[0] ?? ''
  const flow = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { state: string, next?: string }
  return { cookie: pair, state: flow.state, next: flow.next }
}

const realFetch = globalThis.fetch

beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
    if (url.startsWith('https://github.com/login/oauth/access_token'))
      return json({ access_token: 'gh-test-token' })
    if (url.startsWith('https://api.github.com/user/emails'))
      return json([{ email: EMAIL, primary: true, verified: true }])
    if (url.startsWith('https://api.github.com/user'))
      return json({ id: 55173001, login: 'connect-returner', name: 'Connect Returner', avatar_url: null, email: null })
    return realFetch(input as never, init)
  }) as typeof fetch
})

afterAll(async () => {
  globalThis.fetch = realFetch

  const user = await db.selectFrom('users').where('email', '=', EMAIL).select(['id']).executeTakeFirst()
  if (!user)
    return
  const userId = Number(user.id)
  await db.deleteFrom('sso_identities').where('user_id', '=', userId).execute()
  await db.deleteFrom('oauth_access_tokens').where('user_id', '=', userId).execute()
  const teams = await db.selectFrom('teams').where('user_id', '=', userId).select(['id']).execute()
  await db.deleteFrom('team_members').where('user_id', '=', userId).execute()
  for (const team of teams)
    await db.deleteFrom('teams').where('id', '=', Number(team.id)).execute()
  await db.deleteFrom('users').where('id', '=', userId).execute()
})

describe('single sign-on from the connect approve page', () => {
  test('comes back to the approve page, signed in', async () => {
    const start = await handle(SsoRedirectAction, fakeRequest({ provider: 'github', next: APPROVE }))
    expect(start.status).toBe(302)
    expect(start.headers.get('Location')).toStartWith('https://github.com/')
    const flow = flowOf(start)
    expect(flow.next).toBe(APPROVE)

    const done = await handle(SsoCallbackAction, fakeRequest({ provider: 'github', code: 'test-code', state: flow.state }, flow.cookie))
    expect(done.status).toBe(302)
    expect(done.headers.get('Location')).toBe(APPROVE)

    const cookies = done.headers.getSetCookie()
    expect(cookies.some(c => c.startsWith('sso-flow=;'))).toBe(true)
    expect(cookies.some(c => !c.startsWith('sso-flow=') && c.includes('HttpOnly'))).toBe(true)
    // The session is the baseline week. MySQL stores whole-second expiry
    // timestamps, so token issuance can round the returned lifetime down by
    // one second; the cookie must preserve that issued lifetime.
    const sessionCookie = cookies.find(cookie => cookie.startsWith('auth-token='))
    const maxAge = Number(sessionCookie?.match(/Max-Age=(\d+)/)?.[1])
    expect(maxAge).toBeGreaterThanOrEqual(604799)
    expect(maxAge).toBeLessThanOrEqual(604800)
  })

  test('lands on the dashboard when no return was asked for', async () => {
    const start = await handle(SsoRedirectAction, fakeRequest({ provider: 'github' }))
    const flow = flowOf(start)
    expect(flow.next).toBeUndefined()

    const done = await handle(SsoCallbackAction, fakeRequest({ provider: 'github', code: 'test-code', state: flow.state }, flow.cookie))
    expect(done.headers.get('Location')).toBe('/dashboard/monitors')
  })

  test('never stores a return that is not the approve page', async () => {
    for (const next of ['https://evil.test/', '//evil.test', '/dashboard/settings', '/cli/connect?code=short', `${APPROVE}&then=https://evil.test`]) {
      const start = await handle(SsoRedirectAction, fakeRequest({ provider: 'google', next }))
      expect(start.status).toBe(302)
      expect(flowOf(start).next).toBeUndefined()
    }
  })

  test('cancelling at the provider returns to a sign-in page that still knows the approve page', async () => {
    const start = await handle(SsoRedirectAction, fakeRequest({ provider: 'github', next: APPROVE }))
    const flow = flowOf(start)

    const cancelled = await handle(SsoCallbackAction, fakeRequest({ provider: 'github', error: 'access_denied' }, flow.cookie))
    expect(cancelled.status).toBe(302)
    expect(cancelled.headers.get('Location')).toBe(`/login?error=sso_denied&next=${encodeURIComponent(APPROVE)}`)
  })

  test('a forged state fails without following anything', async () => {
    const start = await handle(SsoRedirectAction, fakeRequest({ provider: 'github', next: APPROVE }))
    const flow = flowOf(start)

    const forged = await handle(SsoCallbackAction, fakeRequest({ provider: 'github', code: 'test-code', state: 'not-the-state' }, flow.cookie))
    expect(forged.headers.get('Location')).toBe('/login?error=sso_state_mismatch')
  })
})

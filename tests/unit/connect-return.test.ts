import { describe, expect, test } from 'bun:test'
import { connectPath, connectReturn, withConnectReturn } from '@stacksjs/hq/connect-return'
import { ssoFailureHref, withSsoReturn } from '../../app/Support/sso-return'

/**
 * Signing in during `buddy hq:connect` comes back to the approve page.
 *
 * A signed-out person who opened the approve link used to be sent to sign in,
 * landed where sign-in always lands, and the connect was lost: the terminal
 * waited for a confirmation nobody was asked for.
 */

const CODE = 'T-7-D_wNoBcWEsXJYgHokh4DB4GtngYPGzdFVM11amk'
const APPROVE = `/cli/connect?code=${CODE}`

const source = (path: string): Promise<string> => Bun.file(new URL(`../../${path}`, import.meta.url)).text()

describe('the return to the connect approve page', () => {
  test('is the approve page with its code', () => {
    expect(connectPath(CODE)).toBe(APPROVE)
    expect(connectReturn(APPROVE)).toBe(APPROVE)
    expect(withConnectReturn('/login', CODE)).toBe(`/login?next=${encodeURIComponent(APPROVE)}`)
    expect(withConnectReturn('/register', CODE)).toBe(`/register?next=${encodeURIComponent(APPROVE)}`)
  })

  test('survives the trip through the sign-in link and back', () => {
    const link = new URL(withConnectReturn('/login', CODE), 'https://app.test')
    expect(connectReturn(link.searchParams.get('next'))).toBe(APPROVE)
  })

  test('is nothing for a code that is not one, so the link is the plain page', () => {
    for (const code of [undefined, null, '', 'short', 'bad code', `${CODE}&next=//evil.example`, `${CODE}#x`, 'a'.repeat(129)]) {
      expect(connectPath(code)).toBe('')
      expect(withConnectReturn('/login', code)).toBe('/login')
    }
  })

  test('follows nothing that only looks like the approve page', () => {
    for (const next of [
      undefined, null, '', '/dashboard', '/cli/connect', '/cli/connect?code=short',
      `/cli/connect?code=${CODE}&next=https://evil.example`,
      `https://evil.example/cli/connect?code=${CODE}`,
      `//evil.example/cli/connect?code=${CODE}`,
      `/cli/connect?code=${CODE}#x`,
      `/cli/connect/../login?code=${CODE}`,
      ` /cli/connect?code=${CODE}`,
      `/cli/connect?code=${CODE}\n`,
      'javascript:alert(1)',
    ])
      expect(connectReturn(next)).toBe('')
  })

  test('takes only the first value of a repeated parameter', () => {
    expect(connectReturn([APPROVE, 'https://evil.example'])).toBe(APPROVE)
    expect(connectReturn(['https://evil.example', APPROVE])).toBe('')
  })
})

describe('the pages that carry it', () => {
  test('the approve page sends a signed-out person to sign in and back, in the same tab', async () => {
    const view = await source('resources/views/cli/connect.stx')
    expect(view).toContain('withConnectReturn(\'/login\', code)')
    expect(view).toContain('withConnectReturn(\'/register\', code)')
    expect(view).toContain('to="{{ signInHref }}"')
    expect(view).toContain('to="{{ registerHref }}"')
    // A new tab is how the approve page got left behind.
    expect(view).not.toContain('target="_blank"')
    // No bare sign-in link or redirect is left that would forget the code.
    expect(view).not.toContain('href="/login"')
    expect(view).not.toContain('href="/register"')
    expect(view).not.toContain('to="/login"')
    expect(view).not.toContain('to="/register"')
    expect(view).not.toContain('navigate(\'/login\'')
  })

  test('sign-in and sign-up go back to it, and nowhere else the address bar names', async () => {
    for (const page of ['resources/views/login.stx', 'resources/views/register.stx']) {
      const view = await source(page)
      expect(view).toContain('import { connectReturn } from \'@stacksjs/hq/connect-return\'')
      // Every navigation after a successful sign-in asks for the return first.
      const navigations = view.match(/^\s*navigate\(.*$/gm) ?? []
      expect(navigations.length).toBeGreaterThan(0)
      for (const line of navigations)
        expect(line).toContain('connectReturn(route.query.next) ||')
      // The raw query value is never a destination.
      expect(view).not.toMatch(/navigate\(\s*route\.query/)
    }
  })
})

describe('single sign-on keeps the return to the approve page', () => {
  test('the start link carries it, and only it', () => {
    expect(withSsoReturn('github', APPROVE)).toBe(`/api/auth/sso/github?next=${encodeURIComponent(APPROVE)}`)
    expect(withSsoReturn('google', '')).toBe('/api/auth/sso/google')
    expect(withSsoReturn('google', 'https://evil.test/cli/connect?code=' + CODE)).toBe('/api/auth/sso/google')
    expect(withSsoReturn('google', '/dashboard')).toBe('/api/auth/sso/google')
  })

  test('a failed sign-on goes back to a sign-in page that still knows it', () => {
    expect(ssoFailureHref('sso_denied', APPROVE)).toBe(`/login?error=sso_denied&next=${encodeURIComponent(APPROVE)}`)
    expect(ssoFailureHref('sso_denied', undefined)).toBe('/login?error=sso_denied')
    expect(ssoFailureHref('sso_denied', '//evil.test')).toBe('/login?error=sso_denied')
    const back = new URL(ssoFailureHref('sso_denied', APPROVE), 'https://app.test')
    expect(connectReturn(back.searchParams.get('next'))).toBe(APPROVE)
  })

  test('the sign-in pages hand it to every way on from them', async () => {
    for (const page of ['resources/views/login.stx', 'resources/views/register.stx']) {
      const view = await source(page)
      expect(view).toContain('const ssoNext = connectReturn(authQuery.get(\'next\'))')
      expect(view).toContain('href="{{ withSsoReturn(p.key, ssoNext) }}"')
      // No single sign-on button is left that would forget the approve page.
      expect(view).not.toContain('href="/api/auth/sso/{{ p.key }}"')
    }
    expect(await source('resources/views/login.stx')).toContain('<StxLink to="{{ registerHref }}">')
    expect(await source('resources/views/register.stx')).toContain('<StxLink to="{{ loginHref }}">')
  })

  test('the approve page asks again when its tab is returned to', async () => {
    const view = await source('resources/views/cli/connect.stx')
    expect(view).toContain('<h1 ref="signin">')
    expect(view).toContain('useEventListener(\'visibilitychange\'')
    expect(view).toContain('if (shown && signInPrompt.current && here)')
    // Window focus also fires on a click arriving from another app, and a
    // reload there would swallow the click on "Sign in".
    expect(view).not.toContain('useEventListener(\'focus\'')
  })
})

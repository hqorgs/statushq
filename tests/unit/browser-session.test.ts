/**
 * The browser session: how long it lasts and what cookie carries it.
 *
 * Sign-in is the framework's (LoginAction, RegisterAction,
 * VerifyTwoFactorLoginAction and LogoutAction from @stacksjs/defaults), and
 * what it issues is decided by two blocks in config/auth.ts. These read that
 * file itself, not a fixture, so a deleted or mistyped block fails here and
 * not as somebody signed out 23 days early or a session cookie sent in the
 * clear.
 *
 * Every framework call is handed the config explicitly, so nothing here
 * depends on which .env the run happens to load.
 */
import { describe, expect, test } from 'bun:test'
import { tmpdir } from 'node:os'
import process from 'node:process'
import {
  authCookie,
  authCookieForBrowserSession,
  browserSessionLogoutRedirect,
  browserSessionRemembered,
  clearAuthCookie,
  resolveBrowserSessionPolicy,
} from '@stacksjs/auth'
import auth from '../../config/auth'

const WEEK_MINUTES = 7 * 24 * 60
const MONTH_MINUTES = 30 * 24 * 60
const WEEK_SECONDS = WEEK_MINUTES * 60
const MONTH_SECONDS = MONTH_MINUTES * 60

/** The cookie attributes config/auth.ts asks for, as the framework writes them. */
function configured(token: string, maxAge: number, secure: boolean): string {
  return authCookie(token, { ...auth.cookie, maxAge, secure })
}

describe('session length', () => {
  test('is a week, and 30 days when "keep me signed in" is checked', () => {
    expect(resolveBrowserSessionPolicy(undefined, auth).expiresInMinutes).toBe(WEEK_MINUTES)
    expect(resolveBrowserSessionPolicy(false, auth).expiresInMinutes).toBe(WEEK_MINUTES)
    expect(resolveBrowserSessionPolicy(true, auth).expiresInMinutes).toBe(MONTH_MINUTES)
  })

  // `rememberedLifetime` defaults to the baseline. Without it the checkbox
  // would still be there and would quietly do nothing.
  test('names the 30 days itself rather than inheriting the week', () => {
    expect(auth.browserSession.rememberedLifetime).toBe(MONTH_SECONDS * 1000)
    expect(auth.browserSession.baselineLifetime).toBe(WEEK_SECONDS * 1000)
    const withoutIt = { tokenExpiry: auth.browserSession.baselineLifetime }
    expect(resolveBrowserSessionPolicy(true, withoutIt).expiresInMinutes).toBe(WEEK_MINUTES)
  })

  test('reads every value the sign-in form can send for the checkbox', () => {
    for (const value of [true, 1, '1', 'true', 'on', 'yes', 'TRUE', ' true '])
      expect(resolveBrowserSessionPolicy(value, auth).expiresInMinutes).toBe(MONTH_MINUTES)
    for (const value of [false, 0, undefined, null, '', '0', 'false', 'off', 'no'])
      expect(resolveBrowserSessionPolicy(value, auth).expiresInMinutes).toBe(WEEK_MINUTES)
    expect(browserSessionRemembered('on')).toBe(true)
  })

  // The cookie is the session and nothing exchanges a refresh token, so a
  // sign-in mints none and its answer carries none.
  test('issues no refresh token', () => {
    expect(resolveBrowserSessionPolicy(true, auth).withRefreshToken).toBe(false)
    expect(resolveBrowserSessionPolicy(undefined, auth).withRefreshToken).toBe(false)
  })
})

describe('the session cookie', () => {
  const token = 'deadbeef'.repeat(10)

  test('is auth-token on the whole site, HttpOnly and SameSite=Lax', () => {
    expect(auth.cookie.name).toBe('auth-token')
    expect(auth.cookie.path).toBe('/')
    expect(auth.cookie.sameSite).toBe('Lax')

    const parts = configured(token, WEEK_SECONDS, true).split('; ')
    expect(parts[0]).toBe(`auth-token=${token}`)
    expect(parts).toContain('Path=/')
    expect(parts).toContain('HttpOnly')
    expect(parts).toContain('SameSite=Lax')
    expect(parts).toContain('Secure')
    expect(parts.some(part => part.startsWith('Domain='))).toBe(false)
  })

  // Access tokens are 80 hex characters, which cookie encoding leaves alone:
  // what the page reads back is what the database holds.
  test('carries the token unchanged', () => {
    expect(token).toHaveLength(80)
    expect(configured(token, 60, false)).toStartWith(`auth-token=${token};`)
  })

  // The cookie and the token row are stamped from one number, so the browser
  // never keeps a cookie the database has expired, or drops a live one.
  test('lives exactly as long as the token it carries', () => {
    expect(authCookieForBrowserSession(token, WEEK_SECONDS)).toContain(`Max-Age=${WEEK_SECONDS}`)
    expect(authCookieForBrowserSession(token, MONTH_SECONDS)).toContain(`Max-Age=${MONTH_SECONDS}`)
    for (const lifetime of [undefined, 0, -1, 1.5])
      expect(() => authCookieForBrowserSession(token, lifetime)).toThrow(TypeError)
  })

  test('is cleared with the attributes it was set with', () => {
    const parts = clearAuthCookie({ ...auth.cookie, secure: true }).split('; ')
    expect(parts[0]).toBe('auth-token=')
    expect(parts).toContain('Max-Age=0')
    expect(parts).toContain('Path=/')
    expect(parts).toContain('HttpOnly')
    expect(parts).toContain('SameSite=Lax')
  })
})

describe('Secure', () => {
  // Decided in config/auth.ts from the environment's name, the rule this app
  // has always used, and not left to the framework's reading of APP_URL: that
  // falls back to a loopback host when APP_URL is missing, and a loopback host
  // drops the flag.
  //
  // Run from outside the checkout: bunfig.toml there preloads the env plugin,
  // which loads a developer's .env over the environment handed in here.
  const configPath = new URL('../../config/auth.ts', import.meta.url).pathname
  const secureFor = async (env: Record<string, string>): Promise<string> => {
    const proc = Bun.spawn(['bun', '-e', `const { default: auth } = await import(${JSON.stringify(configPath)}); console.log(String(auth.cookie.secure))`], {
      cwd: tmpdir(),
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const out = await new Response(proc.stdout).text()
    await proc.exited
    return out.trim().split('\n').pop() ?? ''
  }

  test('is a decision, not an inference', () => {
    expect(typeof auth.cookie.secure).toBe('boolean')
  })

  test('is set in production and staging, whatever APP_URL says', async () => {
    expect(await secureFor({ APP_ENV: 'production' })).toBe('true')
    expect(await secureFor({ APP_ENV: 'staging', APP_URL: 'http://localhost:3000' })).toBe('true')
    // A value that never decrypted is not a local environment either.
    expect(await secureFor({ APP_ENV: 'encrypted:v2:abc' })).toBe('true')
  }, 30_000)

  test('is left off only where plain HTTP is the development reality', async () => {
    for (const name of ['local', 'development', 'dev', 'test', 'testing'])
      expect(await secureFor({ APP_ENV: name, APP_URL: 'https://status.hqorgs.com' })).toBe('false')
  }, 60_000)
})

describe('signing out', () => {
  const asking = (accept: string) => ({ headers: new Headers({ accept }) })

  // A fetch from the dashboard or account page is answered in JSON. Only a
  // plain HTML navigation is sent on to the sign-in page.
  test('sends an HTML navigation to the sign-in page, and nothing else', () => {
    expect(auth.browserSession.logoutRedirect).toBe('/login')
    expect(browserSessionLogoutRedirect(asking('text/html,application/xhtml+xml'), auth)).toBe('/login')
    expect(browserSessionLogoutRedirect(asking('*/*'), auth)).toBeUndefined()
    expect(browserSessionLogoutRedirect(asking('application/json'), auth)).toBeUndefined()
  })
})

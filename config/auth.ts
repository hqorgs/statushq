import type { AuthConfig } from '@stacksjs/types'
import process from 'node:process'
import { env } from '@stacksjs/env'

/**
 * **Authentication Configuration**
 *
 * This configuration defines all of your authentication options. Because Stacks is fully-typed,
 * you may hover any of the options below and the definitions will be provided. In case
 * you have any questions, feel free to reach out via Discord or GitHub Discussions.
 */
export default {
  enabled: true,

  /**
   * The authentication guard to use for your application.
   */
  default: 'api',

  /**
   * The authentication guards available for your application.
   */
  guards: {
    api: {
      driver: 'token',
      provider: 'users',
    },
  },

  /**
   * The authentication providers available for your application.
   */
  providers: {
    users: {
      driver: 'database',
      table: 'users',
    },
  },

  /**
   * The username field used for authentication.
   */
  username: env.AUTH_USERNAME_FIELD || 'email',

  /**
   * The password field used for authentication.
   */
  password: env.AUTH_PASSWORD_FIELD || 'password',

  /**
   * Access-token expiry in milliseconds (default: 7 days).
   *
   * The lifetime of a token issued WITHOUT a browser-session policy: a
   * personal access token or an API client's bearer. Every way a browser
   * signs in (password, two-factor, register, passkey, single sign-on, an
   * accepted invite) reads the `browserSession` block below instead, whose
   * baseline is the same week. AUTH_TOKEN_EXPIRY overrides it per
   * environment.
   */
  tokenExpiry: env.AUTH_TOKEN_EXPIRY || 7 * 24 * 60 * 60 * 1000,

  /**
   * Browser session policy, in milliseconds.
   *
   * The framework's LoginAction, RegisterAction and VerifyTwoFactorLoginAction
   * issue the session from these two lifetimes, and so do this app's own
   * passkey, single sign-on and invite sign-ins: `rememberedLifetime` when the
   * sign-in form's "remember me" box is checked and `baselineLifetime`
   * otherwise. That one number stamps BOTH the `oauth_access_tokens.expires_at`
   * row and the cookie's Max-Age, and nothing extends either afterwards
   * (`getUserFromToken` bumps `updated_at` and leaves `expires_at` alone), so
   * it is the real session cap: a signed-in operator is signed out exactly
   * this long after signing in, whatever they do meanwhile.
   *
   * `rememberedLifetime` is written out because it DEFAULTS TO
   * `baselineLifetime` when omitted: leaving it out would quietly turn 30 days
   * into 7 with no error anywhere. tests/unit/browser-session.test.ts holds it.
   */
  browserSession: {
    baselineLifetime: 7 * 24 * 60 * 60 * 1000,
    rememberedLifetime: 30 * 24 * 60 * 60 * 1000,

    // No refresh token. No refresh route is mounted and no cookie stores one:
    // the `auth-token` cookie IS the session. A server-rendered stx page
    // cannot set response headers, so there is nowhere to rotate it anyway.
    withRefreshToken: false,

    // The dashboard signs out with a plain <form method="POST"> (app-nav.stx),
    // a full-page navigation: it lands on the sign-in page instead of
    // rendering the JSON answer. A fetch is answered in JSON either way.
    logoutRedirect: '/login',
  },

  /**
   * The session cookie's attributes.
   *
   * What the app's own cookie helper wrote before the framework took sign-in
   * over, so a browser sees the same cookie: `auth-token`, whole site,
   * HttpOnly (always), SameSite=Lax. The server-rendered dashboard has no
   * other way to know who is asking.
   *
   * `secure` is decided here and not left to the framework's inference from
   * `config.app.url`, which falls back to a loopback host when APP_URL is
   * absent or could not be decrypted, and would then drop Secure from a 7 to
   * 30 day session cookie with nothing to notice it. Read from process.env, not
   * the typed `env`, for the same reason: an undecryptable value there is
   * undefined. The predicate is the one the app always used: Secure everywhere
   * except a local or test environment.
   */
  cookie: {
    name: 'auth-token',
    path: '/',
    sameSite: 'Lax',
    secure: !['', 'local', 'development', 'dev', 'test', 'testing']
      .includes(String(process.env.APP_ENV ?? process.env.NODE_ENV ?? '').toLowerCase()),
  },

  /**
   * Refresh-token expiry in milliseconds. NOT WIRED UP: there is no refresh
   * exchange in this app (no refresh route, no client refresh loop), and
   * `browserSession.withRefreshToken` is off, so a browser sign-in mints none.
   * Kept only because the framework AuthConfig type carries the field.
   */
  refreshTokenExpiry: env.AUTH_REFRESH_TOKEN_EXPIRY || 30 * 24 * 60 * 60 * 1000,

  /**
   * The token rotation time in hours (default: 24 hours).
   */
  tokenRotation: env.AUTH_TOKEN_ROTATION || 24,

  /**
   * The token abilities that are granted by default.
   */
  defaultAbilities: ['*'],

  /**
   * The token name used when creating new tokens.
   *
   * The cookie is named by `cookie.name` above. This is the label a token row
   * carries; the framework falls back to it for the cookie only when
   * `cookie.name` is unset, and the two are the same string here.
   */
  defaultTokenName: 'auth-token',

  /**
   * Password reset configuration.
   */
  passwordReset: {
    /**
     * Token expiration time in minutes.
     * After this time, the reset link becomes invalid.
     *
     * @default 60
     */
    expire: env.AUTH_PASSWORD_RESET_EXPIRE ||60,

    /**
     * Where the emailed link points.
     *
     * Must match the page that exists. Before resources/views/reset-password.stx
     * was added there was no page at all, and /reset-password answered 404 while
     * /forgot-password answered 200 with the marketing homepage from the
     * catch-all - so a reset email would have delivered a valid token to a dead
     * end. Stated explicitly rather than left to the framework default for that
     * reason: the two have to be changed together or not at all.
     */
    url: '/reset-password?token={token}&email={email}',

    /**
     * Throttle time in seconds between password reset requests.
     * Users must wait this long before requesting another reset email.
     *
     * @default 60
     */
    throttle: env.AUTH_PASSWORD_RESET_THROTTLE ||60,
  },
} satisfies AuthConfig

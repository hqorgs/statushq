import { Action } from '@stacksjs/actions'
import { Auth, authCookieForBrowserSession, register, resolveBrowserSessionPolicy } from '@stacksjs/auth'
import { dispatch } from '@stacksjs/events'
import { User } from '@stacksjs/orm'
import SsoIdentity from '../../Models/SsoIdentity'
import TeamMember from '../../Models/TeamMember'
import { createPersonalTeam } from '../../lib/teamContext'
import { createSocialProvider, ssoProvider } from '../../../config/sso'
import { connectReturn } from '@stacksjs/hq/connect-return'
import { clearFlowCookie, constantTimeEqual, decodeJwtPayload, discover, randomToken, readFlowCookie, redirectUri } from '../../Support/oidc'
import { ssoFailureHref } from '../../Support/sso-return'

/**
 * Second leg of SSO login: GET (or, for Apple's form_post, POST)
 * /api/auth/sso/{provider}/callback.
 *
 * Validates the signed flow cookie (state match, freshness), then turns
 * the authorization code into a verified identity:
 *
 * - kind 'social' (Google, Apple, GitHub): the @stacksjs/socials driver
 *   exchanges the code and produces a normalized SocialUser. Apple's
 *   id_token nonce is additionally checked against the flow cookie, and
 *   the user's name — which Apple only ever sends in the first-auth
 *   form_post `user` field — is read from the request body.
 * - kind 'oidc' (Okta, Entra, generic): exchanges the code (with the
 *   PKCE verifier) and validates the id_token claims: iss must equal the
 *   discovery issuer, aud must contain our client_id, exp in the future,
 *   nonce must match the one we sent. Signature checking is intentionally
 *   replaced by TLS server validation, which OIDC Core 3.1.3.7 permits
 *   for the code flow (see oidc.ts docblock).
 *
 * Account rules (shared by both kinds):
 * - (provider, sub) already linked: log that user in.
 * - Unlinked but a user exists with the IdP-asserted email: link and log
 *   in, unless the IdP says the email is unverified (an unverified
 *   address must never take over an existing local account).
 * - No user: provision one (random password, own team), mirroring
 *   RegisterAction, then link.
 *
 * Local TOTP 2FA is deliberately not challenged on this path: the IdP
 * owns the authentication ceremony (and typically its own MFA), which is
 * the same call Oh Dear and most SaaS make for SSO logins.
 *
 * Every failure lands on /login?error=... rather than a JSON error,
 * because this is a full-page browser navigation.
 */

function fail(reason: string, next?: unknown): Response {
  return new Response(null, {
    status: 302,
    headers: { 'Location': ssoFailureHref(reason, next), 'Set-Cookie': clearFlowCookie() },
  })
}

/** What the account rules below need to know about the authenticated identity. */
interface SsoAssertedIdentity {
  subject: string
  email: string
  name: string
  /** false = provider explicitly reports the email unverified */
  emailVerified: boolean | null | undefined
}

export default new Action({
  name: 'SsoCallbackAction',
  description: 'Complete a single sign-on flow',

  async handle(request) {
    const providerKey = String(request.get('provider') ?? '')
    const provider = ssoProvider(providerKey)
    if (!provider)
      return fail('sso_unknown_provider')

    // Read before anything can fail, so a cancelled or broken sign-in still
    // knows it began on the connect approve page. The cookie is signed, and
    // its `next` is only ever followed through `connectReturn`.
    const flow = readFlowCookie(request.headers.get('cookie'))

    // IdPs report user cancellation / consent errors via ?error=.
    const idpError = request.get('error')
    if (idpError)
      return fail('sso_denied', flow?.next)

    const code = String(request.get('code') ?? '')
    const state = String(request.get('state') ?? '')
    if (!code || !state)
      return fail('sso_missing_code', flow?.next)

    if (!flow || flow.provider !== providerKey || !constantTimeEqual(flow.state, state))
      return fail('sso_state_mismatch')

    let identity: SsoAssertedIdentity

    if (provider.kind === 'social') {
      // --- Code exchange via the @stacksjs/socials driver --------------
      const driver = createSocialProvider(providerKey)
      if (!driver)
        return fail('sso_unknown_provider', flow.next)

      let socialUser
      try {
        driver.setRedirectUrl(redirectUri(request.headers, providerKey))
        const token = await driver.getAccessToken(code)
        socialUser = await driver.getUserByToken(token)
      }
      catch (error) {
        console.error(`[SsoCallbackAction] social exchange failed for ${providerKey}:`, error)
        return fail('sso_exchange_failed', flow.next)
      }

      // Apple echoes our nonce back in the id_token - reject replays.
      const idTokenNonce = (socialUser.raw as { nonce?: unknown } | undefined)?.nonce
      if (providerKey === 'apple' && (!idTokenNonce || !constantTimeEqual(String(idTokenNonce), String(flow.nonce ?? ''))))
        return fail('sso_bad_id_token', flow.next)

      let name = socialUser.name || ''
      if (providerKey === 'apple' && !name) {
        // Only present on the very first authorization, as a JSON string
        // in the form_post body: {"name":{"firstName":..,"lastName":..}}.
        try {
          const rawUser = request.get('user')
          if (typeof rawUser === 'string' && rawUser) {
            const parsed = JSON.parse(rawUser) as { name?: { firstName?: string, lastName?: string } }
            name = [parsed.name?.firstName, parsed.name?.lastName].filter(Boolean).join(' ')
          }
        }
        catch {
          // best-effort; the account falls back to the email local part
        }
      }

      identity = {
        subject: socialUser.id,
        email: socialUser.email?.toLowerCase() ?? '',
        name,
        emailVerified: socialUser.emailVerified,
      }
    }
    else {
      // --- kind 'oidc': code exchange (confidential client + PKCE) -----
      let discovery
      try {
        discovery = await discover(provider.issuer!)
      }
      catch {
        return fail('sso_discovery_failed', flow.next)
      }

      let tokens: { id_token?: string, access_token?: string }
      try {
        const res = await fetch(discovery.token_endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri(request.headers, providerKey),
            client_id: provider.clientId!,
            client_secret: provider.clientSecret!,
            code_verifier: flow.verifier,
          }),
        })
        if (!res.ok) {
          console.error(`[SsoCallbackAction] token exchange failed for ${providerKey}: HTTP ${res.status} ${await res.text()}`)
          return fail('sso_exchange_failed', flow.next)
        }
        tokens = await res.json() as typeof tokens
      }
      catch (error) {
        console.error(`[SsoCallbackAction] token exchange errored for ${providerKey}:`, error)
        return fail('sso_exchange_failed', flow.next)
      }

      if (!tokens.id_token)
        return fail('sso_no_id_token', flow.next)

      // --- id_token claim validation ------------------------------------
      let claims: Record<string, unknown>
      try {
        claims = decodeJwtPayload(tokens.id_token)
      }
      catch {
        return fail('sso_bad_id_token', flow.next)
      }

      const aud = claims.aud
      const audOk = Array.isArray(aud) ? aud.includes(provider.clientId) : aud === provider.clientId
      const expOk = typeof claims.exp === 'number' && claims.exp * 1000 > Date.now()
      const issOk = claims.iss === discovery.issuer
      const nonceOk = typeof claims.nonce === 'string' && typeof flow.nonce === 'string' && constantTimeEqual(claims.nonce, flow.nonce)
      if (!audOk || !expOk || !issOk || !nonceOk)
        return fail('sso_bad_id_token', flow.next)

      const subject = String(claims.sub ?? '')
      if (!subject)
        return fail('sso_bad_id_token', flow.next)

      let email = typeof claims.email === 'string' ? claims.email.toLowerCase() : ''
      let name = typeof claims.name === 'string' ? claims.name : ''
      let claimEmailVerified: boolean | null = typeof claims.email_verified === 'boolean' ? claims.email_verified : null

      if ((!email || !name || claimEmailVerified === null) && discovery.userinfo_endpoint && tokens.access_token) {
        try {
          const res = await fetch(discovery.userinfo_endpoint, {
            headers: { Authorization: `Bearer ${tokens.access_token}` },
          })
          if (res.ok) {
            const info = await res.json() as Record<string, unknown>
            if (!email && typeof info.email === 'string')
              email = info.email.toLowerCase()
            if (!name && typeof info.name === 'string')
              name = info.name
            if (claimEmailVerified === null && typeof info.email_verified === 'boolean')
              claimEmailVerified = info.email_verified
          }
        }
        catch {
          // userinfo is best-effort; the id_token claims may already suffice
        }
      }

      identity = {
        subject,
        email,
        name,
        emailVerified: claimEmailVerified,
      }
    }

    if (!identity.email)
      return fail('sso_no_email', flow.next)

    const { subject, email, name, emailVerified } = identity

    // --- Resolve or provision the local user --------------------------
    let userId: number | null = null

    const linked = await SsoIdentity.where('provider', providerKey).where('subject', subject).first()
    if (linked) {
      userId = linked.user_id as number
    }
    else {
      const existing = await User.where('email', email).first() as unknown as ({ id?: number, disabled_at?: unknown } & Record<string, unknown>) | null
      if (existing) {
        if (existing.disabled_at)
          return fail('sso_login_failed', flow.next)
        // Linking an IdP identity to an existing local account by email
        // requires explicit email_verified === true from the IdP.
        if (emailVerified !== true)
          return fail('sso_email_unverified', flow.next)
        userId = Number(existing.id)
      }
      else {
        // Provision through the regular registration path so hashing,
        // token minting, and events all stay in one code path. The
        // password is random and never shown; password login stays
        // possible only via the reset flow, which requires the inbox.
        const result = await register({ email, name: name || email.split('@')[0], password: randomToken(32) })
        if (!result)
          return fail('sso_provisioning_failed', flow.next)
        const created = await User.where('email', email).first()
        if (!created)
          return fail('sso_provisioning_failed', flow.next)
        userId = created.id as number

        // Give the new user a team to own, through the same helper as
        // RegisterAction and the self-heal path.
        //
        // This used to hand-roll the team with Team.forceCreate and its own
        // TeamMember.create — the third copy of a shape that had already
        // drifted. It missed the unique-name fallback that createPersonalTeam
        // carries, so the second person to sign in through SSO with a given
        // display name collided on teams_name_unique and landed in exactly
        // the no-team state that broke production signups.
        try {
          const existingMembership = await TeamMember.where('user_id', userId).where('status', 'active').first()
          if (!existingMembership)
            await createPersonalTeam(userId, name ?? '', email)
        }
        catch (err) {
          console.error('[SsoCallbackAction] failed to create default team', err)
        }

        dispatch('user:registered', { id: userId, email, name, to: email })
      }

      await SsoIdentity.create({
        user_id: userId,
        provider: providerKey,
        subject,
        email,
      })
    }

    // The framework's browser session at its baseline (single sign-on has no
    // "remember me"), so the cookie and the token row end together.
    const policy = resolveBrowserSessionPolicy(undefined)
    const session = await Auth.loginUsingId(userId, { expiresInMinutes: policy.expiresInMinutes, withRefreshToken: policy.withRefreshToken })
    if (!session)
      return fail('sso_login_failed', flow.next)

    // Two Set-Cookie headers (auth + flow clear) via Headers.append —
    // a plain object would collapse them into one.
    // Back to the `buddy hq:connect` approve page when that is where this
    // sign-in started; `connectReturn` answers nothing for any other value.
    const headers = new Headers({ Location: connectReturn(flow.next) || '/dashboard/monitors' })
    headers.append('Set-Cookie', authCookieForBrowserSession(session.token, session.expiresIn))
    headers.append('Set-Cookie', clearFlowCookie())
    return new Response(null, { status: 302, headers })
  },
})

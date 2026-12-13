import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import { issueLoginChallenge, relyingParty } from '../../Support/webauthn'

export default new Action({
  name: 'PasskeyLoginOptionsAction',
  description: 'Issue WebAuthn authentication options for passkey sign-in',

  async handle() {
    const { rpId } = relyingParty()
    const { id, challenge } = issueLoginChallenge()

    const env = (process.env.APP_ENV ?? process.env.NODE_ENV ?? '').toLowerCase()
    const isLocal = env === '' || env === 'local' || env === 'development' || env === 'dev' || env === 'test' || env === 'testing'
    const cookieParts = [`pk_login_challenge=${id}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=300']
    if (!isLocal)
      cookieParts.push('Secure')

    return response.json({
      challenge,
      rpId,
      allowCredentials: [],
      userVerification: 'required',
      timeout: 60000,
    }, { headers: { 'Set-Cookie': cookieParts.join('; ') } })
  },
})

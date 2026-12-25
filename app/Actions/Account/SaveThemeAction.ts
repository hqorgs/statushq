import { Action } from '@stacksjs/actions'
import { sameOrigin } from '../../Hq/origin'
import { isThemeId, themeCookie } from '../../lib/webTheme'

/**
 * `POST /theme-forms/save`: store a Rex theme for one scheme
 * (hqorgs/statushq#78).
 *
 * The Security page's swatch cards are buttons in a plain form, so this
 * answers a form POST with a redirect back to the picker, the same convention
 * as the other settings forms. Plain HTML keeps the picker working after an
 * stx router swap.
 *
 * The theme is a display preference stored in a cookie, so it needs no
 * session. The origin check stops another site from re-theming a visitor.
 */
export default new Action({
  name: 'SaveThemeAction',
  description: 'Save the light or dark Rex theme for the web dashboard',
  method: 'POST',
  apiResponse: false,

  async handle(request) {
    if (!sameOrigin(request.headers))
      return new Response('Forbidden', { status: 403 })

    const scheme = String(request.get('scheme') ?? '')
    const id = String(request.get('theme') ?? '')
    if ((scheme !== 'light' && scheme !== 'dark') || !isThemeId(scheme, id))
      return new Response('Unknown theme', { status: 422 })

    // Secure only over https, so local dev on http still keeps the cookie.
    const proto = request.headers?.get?.('x-forwarded-proto') || new URL(request.url).protocol.replace(':', '')
    return new Response(null, {
      status: 303,
      headers: {
        'Location': '/dashboard/settings/security#appearance',
        'Set-Cookie': themeCookie(scheme, id, proto === 'https'),
      },
    })
  },
})

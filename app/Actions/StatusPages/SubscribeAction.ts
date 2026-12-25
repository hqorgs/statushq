import { Action } from '@stacksjs/actions'
import { mail } from '@stacksjs/email'
import { response } from '@stacksjs/router'
import { generateSecretToken } from '../../lib/modelOwnership'
import StatusPage from '../../Models/StatusPage'
import StatusPageSubscriber from '../../Models/StatusPageSubscriber'
import { checkInput } from '../../Support/actionInput'
import { escapeHtml, statusPageUnsubscribeUrl } from '../../Support/html'
import { isStatusPageAccessGranted } from '../../Support/statusPageAccess'

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === name) return rest.join('=')
  }
  return null
}

function clientIp(request: { headers?: Headers, ip?: () => string | null }): string {
  const fwd = request.headers?.get('x-forwarded-for')
  if (fwd) return fwd.split(',')[0]!.trim()
  const realIp = request.headers?.get('x-real-ip')
  if (realIp) return realIp.trim()
  return (typeof request.ip === 'function' ? request.ip() : '') || ''
}

export default new Action({
  name: 'SubscribeAction',
  description: 'Subscribe an email address to a status page\'s incident notifications',

  async handle(request) {
    const slug = String(request.get('slug') ?? '').trim()
    const input = await checkInput<{ email: string }>(
      { email: request.get('email') },
      { email: { validator: 'ContactEmail', message: 'A valid email address is required' } },
    )
    if (!input.ok)
      return response.json({ success: false, message: input.message }, { status: 422 })
    const { email } = input.value

    const statusPage = await StatusPage.where('slug', slug).where('is_public', true).first()
    if (!statusPage)
      return response.json({ success: false, message: 'Status page not found' }, { status: 404 })

    // Gated status pages must enforce access control before accepting subscriptions.
    const unlockCookie = readCookie(request.headers?.get('cookie') ?? null, `status_unlock_${slug}`)
    const allowed = await isStatusPageAccessGranted({
      accessType: statusPage.access_type,
      statusPageId: statusPage.id,
      allowedIpRanges: statusPage.allowed_ip_ranges,
      passwordHash: statusPage.password_hash,
      ip: clientIp(request as never),
      unlockCookie,
    })
    if (!allowed)
      return response.json({ success: false, message: 'Status page not found' }, { status: 404 })

    const existing = await StatusPageSubscriber.where('status_page_id', statusPage.id).where('email', email).first()
    if (existing)
      return { success: true, message: 'Already subscribed' }

    const unsubscribeToken = generateSecretToken()
    await StatusPageSubscriber.create({
      status_page_id: statusPage.id,
      email,
      unsubscribeToken,
      confirmedAt: new Date().toISOString(),
    })

    const unsubUrl = statusPageUnsubscribeUrl(slug, unsubscribeToken, statusPage.custom_domain)
    const safeTitle = escapeHtml(statusPage.title)
    const safeUnsub = escapeHtml(unsubUrl)

    await mail.send({
      to: email,
      subject: `Subscribed to ${statusPage.title}`,
      text: `You'll now be emailed about incidents on ${statusPage.title}. Unsubscribe: ${unsubUrl}`,
      html: `<p>You'll now be emailed about incidents on ${safeTitle}.</p><p><a href="${safeUnsub}">Unsubscribe</a></p>`,
    }).catch(() => {})

    return { success: true, message: 'Subscribed' }
  },
})

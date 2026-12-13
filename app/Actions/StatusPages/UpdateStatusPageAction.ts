import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import { makeHash } from '@stacksjs/security'
import { validateCustomDomain } from '../../lib/modelOwnership'
import StatusPage from '../../Models/StatusPage'
import { requireTeamId } from '../../lib/teamGuard'

export default new Action({
  name: 'UpdateStatusPageAction',
  description: 'Update a status page from a dashboard form post',

  async handle(request) {
    const authTeamId = await requireTeamId(request)
    if (authTeamId instanceof Response)
      return authTeamId

    const id = Number(request.get('id'))
    const statusPage = await StatusPage.where('id', id).where('team_id', authTeamId).first()
    if (!statusPage) return response.json({ error: 'Status page not found' }, { status: 404 })

    const fields: Record<string, unknown> = {}
    for (const key of ['title', 'access_type', 'locale', 'force_theme']) {
      const value = request.get(key)
      if (value !== undefined && value !== null) fields[key] = value
    }

    const rawDomain = request.get('custom_domain')
    if (rawDomain !== undefined && rawDomain !== null) {
      const domainCheck = await validateCustomDomain(rawDomain, id)
      if (!domainCheck.ok) {
        return new Response(null, {
          status: 302,
          headers: { Location: `/dashboard/status-pages/${id}?error=invalid_domain` },
        })
      }
      fields.custom_domain = domainCheck.domain
    }

    const accessPassword = request.get('access_password')
    if (typeof accessPassword === 'string' && accessPassword.trim().length > 0) {
      fields.password_hash = await makeHash(accessPassword)
    }

    const authDomains = request.get('auth_email_domains')
    if (typeof authDomains === 'string') {
      const list = authDomains.split(/[,\n]+/).map(d => d.trim().toLowerCase()).filter(Boolean)
      fields.auth_email_domains = JSON.stringify(list)
    }

    const ipRanges = request.get('allowed_ip_ranges')
    if (typeof ipRanges === 'string') {
      const list = ipRanges.split(/[,\n]+/).map(r => r.trim()).filter(Boolean)
      fields.allowed_ip_ranges = JSON.stringify(list)
    }

    const isPublic = request.get('is_public')
    if (isPublic !== undefined) fields.is_public = isPublic === 'true' || isPublic === '1' || isPublic === 'on'

    const logoUrl = request.get('logo_url')
    const primaryColor = request.get('primary_color')
    if (logoUrl !== undefined || primaryColor !== undefined) {
      fields.branding = JSON.stringify({
        logoUrl: typeof logoUrl === 'string' ? logoUrl.trim() : '',
        primaryColor: typeof primaryColor === 'string' ? primaryColor.trim() : '',
      })
    }

    await statusPage.update(fields)

    return new Response(null, { status: 302, headers: { Location: `/dashboard/status-pages/${id}?saved=1` } })
  },
})

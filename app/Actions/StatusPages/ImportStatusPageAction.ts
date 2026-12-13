import { PAYMENT_REQUIRED } from '../../lib/http'
import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import { limitReachedMessage, planForTeam } from '../../../config/plans'
import { requireTeamId } from '../../lib/teamGuard'
import Monitor from '../../Models/Monitor'
import StatusPage from '../../Models/StatusPage'
import StatusPageMonitor from '../../Models/StatusPageMonitor'
import { assertPublicMonitorUrl, OutboundUrlError } from '../../Support/outbound'
import { fetchNormalizedStatusPage } from '../../Support/statusPageProviders'

const MAX_IMPORT_COMPONENTS = 200

function slugify(input: string): string {
  return input.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'imported'
}

export default new Action({
  name: 'ImportStatusPageAction',
  description: 'Import an existing status page from a competitor service',

  async handle(request) {
    const authTeamId = await requireTeamId(request)
    if (authTeamId instanceof Response)
      return authTeamId

    const requestedTeamId = request.get('team_id') != null ? Number(request.get('team_id')) : authTeamId
    if (requestedTeamId !== authTeamId)
      return response.forbidden('You do not have access to this team')

    const teamId = authTeamId
    const provider = String(request.get('provider') ?? '')
    const rawSourceUrl = String(request.get('source_url') ?? '').trim()

    if (!['statuspage', 'instatus', 'betterstack'].includes(provider))
      return response.json({ error: 'provider must be one of: statuspage, instatus, betterstack' }, { status: 422 })
    if (!rawSourceUrl)
      return response.json({ error: 'source_url is required' }, { status: 422 })

    // Strip query/hash before appending provider JSON paths and enforce public HTTPS URL.
    let validatedOrigin: string
    try {
      const parsed = await assertPublicMonitorUrl(rawSourceUrl, { allowHttp: false, allowPrivate: false })
      validatedOrigin = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
    }
    catch (error) {
      const msg = error instanceof OutboundUrlError ? error.message : 'source_url must be a valid public https:// URL'
      return response.json({ error: msg }, { status: 422 })
    }

    const [existingPages, existingMonitors, resolvedPlan] = await Promise.all([
      StatusPage.where('team_id', teamId).get(),
      Monitor.where('team_id', teamId).get(),
      planForTeam(teamId),
    ])
    const { plan, limits } = resolvedPlan
    if (existingPages.length >= limits.statusPages) {
      return response.json(
        { error: limitReachedMessage('status pages', limits.statusPages, plan) },
        { status: PAYMENT_REQUIRED },
      )
    }

    let imported
    try {
      imported = await fetchNormalizedStatusPage(provider as 'statuspage' | 'instatus' | 'betterstack', validatedOrigin)
    }
    catch (error) {
      const msg = error instanceof OutboundUrlError ? error.message : 'Could not fetch source status page'
      return response.json({ error: msg }, { status: 502 })
    }

    const remainingMonitors = Number.isFinite(limits.monitors)
      ? Math.max(0, limits.monitors - existingMonitors.length)
      : MAX_IMPORT_COMPONENTS
    const maxComponents = Math.min(remainingMonitors, MAX_IMPORT_COMPONENTS)
    const componentsToImport = imported.components.slice(0, maxComponents)

    const title = String(request.get('title') ?? imported.title)
    const requestedSlug = request.get('slug')
    const slug = requestedSlug ? slugify(String(requestedSlug)) : slugify(title)

    const statusPage = await StatusPage.create({
      teamId,
      slug,
      title,
      isPublic: true,
    })

    let monitorsCreated = 0
    for (const [index, component] of componentsToImport.entries()) {
      const monitor = await Monitor.create({
        teamId,
        name: component.name,
        url: validatedOrigin,
        type: 'uptime',
        enabled: false,
        checkIntervalSeconds: Math.max(300, limits.checkIntervalFloorSeconds),
        status: component.status,
      })

      await StatusPageMonitor.create({
        status_page_id: statusPage.id,
        monitor_id: monitor.id,
        displayName: component.name,
        displayOrder: index,
      })

      monitorsCreated++
    }

    return response.json({
      statusPage,
      monitorsImported: monitorsCreated,
      monitorsSkipped: Math.max(0, imported.components.length - monitorsCreated),
      note: 'Imported monitors are disabled and point at the source page URL as a placeholder. Re-point each at a real, checkable URL and enable it.',
    }, { status: 201 })
  },
})

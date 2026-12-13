import { eventAction } from '../../lib/eventAction'
import DeliverWebhook from '../../Jobs/DeliverWebhook'
import Monitor from '../../Models/Monitor'
import WebhookSubscription from '../../Models/WebhookSubscription'

/**
 * Fires on `checkresult:created` (registered in app/Events.ts, via
 * CheckResult's `observe: ['create']` trait) — fans out to every enabled
 * webhook subscription for the check's team. High-volume by design (every
 * check, not just incidents); short-circuits immediately when a team has
 * no subscriptions so this is a no-op for the common case.
 */
const SUBS_CACHE_TTL_MS = 30_000
const SUBS_CACHE_MAX = 1000
const teamSubsCache = new Map<number, { subs: Array<{ id: number }>, expiresAt: number }>()
let globalHasAnyWebhookCache: { hasAny: boolean, expiresAt: number } | null = null

async function hasAnyEnabledWebhook(): Promise<boolean> {
  if (process.env.APP_ENV === 'production') {
    const now = Date.now()
    if (globalHasAnyWebhookCache && now < globalHasAnyWebhookCache.expiresAt)
      return globalHasAnyWebhookCache.hasAny
    const anySub = await WebhookSubscription.where('enabled', true).limit(1).first()
    const hasAny = Boolean(anySub)
    globalHasAnyWebhookCache = { hasAny, expiresAt: now + SUBS_CACHE_TTL_MS }
    return hasAny
  }
  const anySub = await WebhookSubscription.where('enabled', true).limit(1).first()
  return Boolean(anySub)
}

async function enabledTeamSubscriptions(teamId: number): Promise<Array<{ id: number }>> {
  if (process.env.APP_ENV === 'production') {
    const now = Date.now()
    const cached = teamSubsCache.get(teamId)
    if (cached && now < cached.expiresAt)
      return cached.subs
    const subs = await WebhookSubscription.where('team_id', teamId).where('enabled', true).get()
    const slim = subs.map((s: any) => ({ id: s.id }))
    if (teamSubsCache.size >= SUBS_CACHE_MAX) {
      const oldest = teamSubsCache.keys().next().value
      if (oldest !== undefined)
        teamSubsCache.delete(oldest)
    }
    teamSubsCache.set(teamId, { subs: slim, expiresAt: now + SUBS_CACHE_TTL_MS })
    return slim
  }
  return WebhookSubscription.where('team_id', teamId).where('enabled', true).get()
}

export default eventAction({
  name: 'DeliverCheckResultWebhooks',
  description: 'Fan out a check result to the team\'s webhook subscriptions',

  async handle(checkResult: { id: number, monitor_id: number, status: string, response_time_ms: number | null, checked_at: string }) {
    if (!(await hasAnyEnabledWebhook()))
      return

    const monitor = await Monitor.find(checkResult.monitor_id)
    if (!monitor) return

    const subscriptions = await enabledTeamSubscriptions(monitor.team_id)
    if (subscriptions.length === 0) return

    const data = {
      checkResultId: checkResult.id,
      monitorId: monitor.id,
      monitorName: monitor.name,
      monitorType: monitor.type,
      status: checkResult.status,
      responseTimeMs: checkResult.response_time_ms,
      checkedAt: checkResult.checked_at,
    }

    for (const subscription of subscriptions) {
      await DeliverWebhook.dispatch({
        subscriptionId: subscription.id,
        event: 'check_result.created',
        data,
      })
    }
  },
})

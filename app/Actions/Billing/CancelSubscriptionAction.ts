import { Action } from '@stacksjs/actions'
import { db } from '@stacksjs/database'
import { log } from '@stacksjs/logging'
import { manageSubscription } from '@stacksjs/payments'
import { response } from '@stacksjs/router'
import { getTeamOwnerUserId } from '../../../config/plans'
import { requireTeamRole } from '../../lib/teamGuard'

export default new Action({
  name: 'CancelSubscriptionAction',
  description: "Cancel the team owner's active paid subscription",

  async handle(request) {
    const actor = await requireTeamRole(request, ['owner'], 'Only the team owner can cancel billing')
    if (actor instanceof Response)
      return actor
    const authTeamId = actor.teamId

    const requestedTeamId = Number(request.get('team_id'))
    if (requestedTeamId && requestedTeamId !== authTeamId)
      return response.json({ error: 'You do not have access to this team' }, { status: 403 })

    const teamId = authTeamId
    const ownerUserId = await getTeamOwnerUserId(teamId)
    if (!ownerUserId)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&error=no_owner` } })

    const subscription = await db
      .selectFrom('subscriptions')
      .where('user_id', '=', ownerUserId)
      .where('provider_status', '=', 'active')
      .orderBy('id', 'desc')
      .select(['provider_id'])
      .executeTakeFirst()

    if (!subscription?.provider_id)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&error=no_active_subscription` } })

    try {
      await manageSubscription.cancel(String(subscription.provider_id))
    }
    catch (error) {
      log.error(`[billing] cancel failed for team ${teamId}: ${error instanceof Error ? error.message : String(error)}`)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&error=cancel_failed` } })
    }

    return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&cancelled=1` } })
  },
})

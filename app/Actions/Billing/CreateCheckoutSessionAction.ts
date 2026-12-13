import process from 'node:process'
import { Action } from '@stacksjs/actions'
import { config } from '@stacksjs/config'
import { db } from '@stacksjs/database'
import { log } from '@stacksjs/logging'
import { manageCustomer, stripe } from '@stacksjs/payments'
import { response } from '@stacksjs/router'
import { PAID_PLAN, PAID_PLAN_PRICE_USD_CENTS, PLAN_STRIPE_PRICE_ID, getTeamOwnerUserId } from '../../../config/plans'
import User from '../../Models/User'
import { requireTeamRole } from '../../lib/teamGuard'

export default new Action({
  name: 'CreateCheckoutSessionAction',
  description: 'Start a Stripe subscription checkout for the paid plan',

  async handle(request) {
    const actor = await requireTeamRole(request, ['owner'], 'Only the team owner can manage billing')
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

    // Prevent duplicate active Stripe subscriptions for the same team owner.
    const existingActive = await db
      .selectFrom('subscriptions')
      .where('user_id', '=', ownerUserId)
      .where('provider_status', 'in', ['active', 'trialing'])
      .select(['id'])
      .executeTakeFirst()
    if (existingActive)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&error=already_subscribed` } })

    const owner = await User.find(ownerUserId)
    if (!owner)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&error=no_owner` } })

    const appUrl = config.app?.url ? `https://${config.app.url}` : `http://localhost:${process.env.PORT || '3000'}`
    const successUrl = `${appUrl}/dashboard/settings/billing?team_id=${teamId}&checkout=success`
    const cancelUrl = `${appUrl}/dashboard/settings/billing?team_id=${teamId}&checkout=cancelled`

    let customer
    try {
      customer = await manageCustomer.createOrGetStripeUser(owner as never, {})
    }
    catch (error) {
      log.error(`[billing] createOrGetStripeUser failed for team ${teamId}: ${error instanceof Error ? error.message : String(error)}`)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&error=checkout_failed` } })
    }

    const lineItem = PLAN_STRIPE_PRICE_ID
      ? { price: PLAN_STRIPE_PRICE_ID, quantity: 1 }
      : {
          price_data: {
            currency: 'usd',
            unit_amount: PAID_PLAN_PRICE_USD_CENTS,
            recurring: { interval: 'month' as const },
            product_data: { name: 'Status Pro' },
          },
          quantity: 1,
        }

    let session
    try {
      session = await stripe.checkout.sessions.create({
        customer: customer.id,
        mode: 'subscription',
        line_items: [lineItem],
        success_url: successUrl,
        cancel_url: cancelUrl,
        allow_promotion_codes: true,
        metadata: { plan: PAID_PLAN, team_id: String(teamId) },
        subscription_data: { metadata: { plan: PAID_PLAN, team_id: String(teamId) } },
      })
    }
    catch (error) {
      log.error(`[billing] checkout.sessions.create failed for team ${teamId}: ${error instanceof Error ? error.message : String(error)}`)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&error=checkout_failed` } })
    }

    if (!session.url)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/billing?team_id=${teamId}&error=no_checkout_url` } })

    return new Response(null, { status: 302, headers: { Location: session.url } })
  },
})

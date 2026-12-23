import { Action } from '@stacksjs/actions'
import { resolveAuthenticatedUser } from '@stacksjs/auth'
import { response } from '@stacksjs/router'
import TeamMember from '../../Models/TeamMember'

/**
 * `POST /team-invites/:uuid/accept` - links the authenticated user to a pending
 * team invite whose `invited_email` matches their account email. Never trusts a
 * caller-supplied `user_id`.
 */
export default new Action({
  name: 'AcceptTeamInviteAction',
  description: 'Accept a pending team invite',

  async handle(request): Promise<Response> {
    const user = await resolveAuthenticatedUser(request as never) as { id?: number | string, email?: string, disabled_at?: unknown } | null
    if (!user?.id || !user.email)
      return response.unauthorized('Authentication required')
    if (user.disabled_at)
      return response.forbidden('Account is disabled')

    const uuid = String(request.get('uuid') ?? '').trim()
    if (!uuid)
      return response.json({ error: 'invite uuid is required' }, { status: 422 })

    const member = await TeamMember.where('uuid', uuid).first()
    if (!member || member.status !== 'pending')
      return response.json({ error: 'invite not found' }, { status: 404 })

    const invitedEmail = String(member.invited_email ?? '').trim().toLowerCase()
    if (!invitedEmail || invitedEmail !== String(user.email).trim().toLowerCase())
      return response.forbidden('This invite belongs to a different email address')

    await member.update({ user_id: Number(user.id), status: 'active', joined_at: new Date().toISOString() })
    return response.json(await TeamMember.find(member.id), { status: 200 })
  },
})

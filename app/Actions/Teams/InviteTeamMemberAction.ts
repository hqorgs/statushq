import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import SendTeamInviteEmail from '../../Jobs/SendTeamInviteEmail'
import TeamMember from '../../Models/TeamMember'
import { requireTeamRole } from '../../lib/teamGuard'
import { checkInput } from '../../Support/actionInput'
import type { TeamRoleName } from '../../Validators/TeamRole'

/**
 * `POST /teams/:id/invite` - creates a pending TeamMember row by email and
 * emails the invited address their acceptance link. Restricted to active team
 * owners and admins (only an owner may invite another owner), and scoped to
 * the caller's authenticated team. The invite `uuid` is emailed rather than
 * echoed in the JSON response so a compromised API read cannot mint invites
 * and immediately accept them.
 */
export default new Action({
  name: 'InviteTeamMemberAction',
  description: 'Invite a user to a team by email',

  async handle(request) {
    const actor = await requireTeamRole(request, ['owner', 'admin'], 'Only team owners and admins can invite members')
    if (actor instanceof Response)
      return actor

    const requestedTeamId = Number(request.get('id'))
    if (requestedTeamId && requestedTeamId !== actor.teamId)
      return response.forbidden('You do not have access to this team')

    const teamId = actor.teamId
    const requestedRole = String(request.get('role') ?? 'member')
    const input = await checkInput<{ email: string, role: TeamRoleName }>(
      { email: request.get('email'), role: requestedRole },
      {
        email: { validator: 'ContactEmail', message: 'a valid email is required' },
        role: { validator: 'TeamRole', message: `invalid role '${requestedRole}'` },
      },
    )
    if (!input.ok)
      return response.json({ error: input.message }, { status: 422 })
    const { email, role } = input.value
    if (role === 'owner' && actor.role !== 'owner')
      return response.forbidden('Only a team owner can invite another owner')

    const existing = await TeamMember.where('team_id', teamId).where('invited_email', email).first()
    if (existing) {
      return response.json({
        id: existing.id,
        team_id: existing.team_id,
        invited_email: existing.invited_email,
        role: existing.role,
        status: existing.status,
        invited_at: existing.invited_at,
      }, { status: 200 })
    }

    const member = await TeamMember.create({
      teamId,
      invitedEmail: email,
      role,
      status: 'pending',
      invitedAt: new Date().toISOString(),
    })

    // Best-effort on the sync queue driver: the invite row already exists,
    // so a mail-transport failure must not 500 the request.
    await SendTeamInviteEmail.dispatch({ email, teamId, role, inviteUuid: member.uuid }).catch(() => {})

    return response.json({
      id: member.id,
      team_id: member.team_id,
      invited_email: member.invited_email,
      role: member.role,
      status: member.status,
      invited_at: member.invited_at,
    }, { status: 201 })
  },
})

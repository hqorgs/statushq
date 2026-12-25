import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import SendTeamInviteEmail from '../../Jobs/SendTeamInviteEmail'
import TeamMember from '../../Models/TeamMember'
import { requireTeamRole } from '../../lib/teamGuard'
import { checkInput } from '../../Support/actionInput'
import type { TeamRoleName } from '../../Validators/TeamRole'

export default new Action({
  name: 'DashboardInviteTeamMemberAction',
  description: 'Invite a team member from a dashboard form',

  async handle(request) {
    const actor = await requireTeamRole(request, ['owner', 'admin'], 'Only team owners and admins can invite members')
    if (actor instanceof Response)
      return actor
    const authTeamId = actor.teamId

    const requestedTeamId = Number(request.get('id'))
    if (requestedTeamId && requestedTeamId !== authTeamId)
      return response.forbidden('You do not have access to this team')

    const input = await checkInput<{ email: string, role: TeamRoleName }>(
      { email: request.get('email'), role: String(request.get('role') ?? 'member') },
      { email: 'ContactEmail', role: 'TeamRole' },
    )
    if (!input.ok)
      return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/team?team_id=${authTeamId}&error=invalid_invite` } })
    const { email, role } = input.value
    if (role === 'owner' && actor.role !== 'owner')
      return response.forbidden('Only a team owner can invite another owner')

    const existing = await TeamMember.where('team_id', authTeamId).where('invited_email', email).first()
    if (!existing) {
      const member = await TeamMember.create({
        teamId: authTeamId,
        invitedEmail: email,
        role,
        status: 'pending',
        invitedAt: new Date().toISOString(),
      })

      await SendTeamInviteEmail.dispatch({ email, teamId: authTeamId, role, inviteUuid: member.uuid }).catch(() => {})
    }

    return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/team?team_id=${authTeamId}&invited=1` } })
  },
})

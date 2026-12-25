import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import TeamMember from '../../Models/TeamMember'
import { requireTeamRole } from '../../lib/teamGuard'
import { checkInput } from '../../Support/actionInput'
import type { TeamRoleName } from '../../Validators/TeamRole'

export default new Action({
  name: 'DashboardUpdateTeamMemberRoleAction',
  description: 'Change a team member\'s role from the dashboard',

  async handle(request) {
    const actor = await requireTeamRole(request, ['owner', 'admin'], 'Only team owners and admins can change member roles')
    if (actor instanceof Response)
      return actor
    const authTeamId = actor.teamId

    const back = (error?: string) => new Response(null, {
      status: 302,
      headers: { Location: `/dashboard/settings/team?team_id=${authTeamId}${error ? `&error=${error}` : '&saved=1'}` },
    })

    // The roles the invite form offers are the only ones accepted here.
    const input = await checkInput<{ id: number, role: TeamRoleName }>(
      { id: request.get('id'), role: String(request.get('role') ?? '') },
      { id: 'PositiveId', role: 'TeamRole' },
    )
    if (!input.ok)
      return back('bad_role')
    const { id, role } = input.value

    const member = await TeamMember.where('id', id).where('team_id', authTeamId).first()
    if (!member)
      return response.forbidden('You do not have access to this team member')

    if (member.role === role)
      return back()

    // Only an owner may promote someone to owner or change an existing owner's role.
    if ((role === 'owner' || member.role === 'owner') && actor.role !== 'owner')
      return response.forbidden('Only a team owner can promote to or demote from owner')

    if (member.role === 'owner' && member.status === 'active') {
      const owners = await TeamMember.where('team_id', authTeamId).where('role', 'owner').where('status', 'active').get()
      if (owners.length <= 1)
        return back('last_owner')
    }

    await member.update({ role })

    return back()
  },
})

import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import TeamMember from '../../Models/TeamMember'
import { requireTeamRole } from '../../lib/teamGuard'

/** The roles the invite form already offers, and the only ones accepted here. */
const ROLES = new Set(['owner', 'admin', 'member'])

export default new Action({
  name: 'DashboardUpdateTeamMemberRoleAction',
  description: 'Change a team member\'s role from the dashboard',

  async handle(request) {
    const actor = await requireTeamRole(request, ['owner', 'admin'], 'Only team owners and admins can change member roles')
    if (actor instanceof Response)
      return actor
    const authTeamId = actor.teamId

    const id = Number(request.get('id'))
    const role = String(request.get('role') ?? '')
    const back = (error?: string) => new Response(null, {
      status: 302,
      headers: { Location: `/dashboard/settings/team?team_id=${authTeamId}${error ? `&error=${error}` : '&saved=1'}` },
    })

    if (!id || !ROLES.has(role))
      return back('bad_role')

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

    await member.update({ role: role as 'member' | 'admin' | 'owner' | null | undefined })

    return back()
  },
})

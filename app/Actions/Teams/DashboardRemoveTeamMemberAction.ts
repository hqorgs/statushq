import { Action } from '@stacksjs/actions'
import { response } from '@stacksjs/router'
import TeamMember from '../../Models/TeamMember'
import { requireTeamRole } from '../../lib/teamGuard'

export default new Action({
  name: 'DashboardRemoveTeamMemberAction',
  description: 'Remove a team member or revoke a pending invite',

  async handle(request) {
    const actor = await requireTeamRole(request, ['owner', 'admin'], 'Only team owners and admins can remove members')
    if (actor instanceof Response)
      return actor
    const authTeamId = actor.teamId

    const id = Number(request.get('id'))
    if (id) {
      const member = await TeamMember.where('id', id).where('team_id', authTeamId).first()
      if (!member)
        return response.forbidden('You do not have access to this team member')

      if (member.role === 'owner' && actor.role !== 'owner')
        return response.forbidden('Only a team owner can remove another owner')

      if (member.role === 'owner' && member.status === 'active') {
        const owners = await TeamMember.where('team_id', authTeamId).where('role', 'owner').where('status', 'active').get()
        if (owners.length <= 1) {
          return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/team?team_id=${authTeamId}&error=last_owner` } })
        }
      }

      await member.delete()
    }

    return new Response(null, { status: 302, headers: { Location: `/dashboard/settings/team?team_id=${authTeamId}&removed=1` } })
  },
})

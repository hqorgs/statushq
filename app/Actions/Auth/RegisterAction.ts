import type { RequestInstance } from '@stacksjs/types'
import { Action } from '@stacksjs/actions'
import FrameworkRegisterAction from '@stacksjs/defaults/app/Actions/Auth/RegisterAction.ts'
import TeamMember from '../../Models/TeamMember'
import { createPersonalTeam } from '../../lib/teamContext'

/** The part of the framework's register answer this action reads. */
interface RegisterAnswer {
  user?: { id?: unknown, email?: unknown }
}

/**
 * The framework's RegisterAction, then a team for the new account to own.
 *
 * Everything about creating the account is the framework's: validation, the
 * hourly sign-up budgets, the name rule (no links), the session it issues from
 * `browserSession` and `cookie` in config/auth.ts, and `user:registered`. This
 * action runs it unchanged and returns its answer unchanged.
 *
 * What it adds is the one thing StatusHQ needs before the next page can load:
 * the dashboard and every write are scoped to a team, and the register page
 * goes straight to /dashboard/onboarding. So the team is made here, before the
 * answer, rather than by a `user:registered` listener. A listener runs beside
 * the response, and the onboarding page heals a team-less account itself
 * (resolveHealedTeamContext): the two racing would give one person two teams.
 *
 * Not the framework's `registration.personalTeams` either: that names every
 * team "<name>'s Team" with no fallback, and `teams.name` is unique, so the
 * second person called Ada could not sign up at all. createPersonalTeam falls
 * back to a per-user name and writes the `owner` and `user_id` columns the
 * uptime reports read. It is shared with the self-heal path and single sign-on.
 *
 * Best-effort, as it always was: the account and its session already exist,
 * and a team that could not be made here is made on the user's next request.
 */
export default new Action({
  name: 'RegisterAction',
  description: 'Register a new user and give them a team to own',
  method: 'POST',

  validations: FrameworkRegisterAction.validations,

  async handle(request: RequestInstance) {
    const answer = await FrameworkRegisterAction.handle(request)
    if (!(answer instanceof Response) || !answer.ok)
      return answer

    const body = await answer.clone().json().catch(() => null) as RegisterAnswer | null
    const userId = Number(body?.user?.id)
    if (Number.isInteger(userId) && userId > 0) {
      const membership = await TeamMember.where('user_id', userId).where('status', 'active').first()
      if (!membership)
        await createPersonalTeam(userId, String(request.get('name') ?? ''), String(body?.user?.email ?? ''))
    }

    return answer
  },
})

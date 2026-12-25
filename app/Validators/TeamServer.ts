import { defineValidator } from '@stacksjs/validation'
import Server from '../Models/Server'
import { isPositiveId, toPositiveId } from './PositiveId'

/**
 * A server id that must belong to the caller's team: `'TeamServer:<teamId>'`.
 *
 * The team is passed in by the action, which has already resolved it from the
 * caller's credentials. It is never read from the request body. The value
 * comes back as the server's id number.
 *
 * A database failure is not caught: it surfaces as a 500, never as a 422 that
 * would tell the caller their input was wrong. Blank input is left to the
 * action, since "no server" is a valid answer there.
 */
export default defineValidator<number>({
  name: 'TeamServer',
  parameterized: true,
  message: 'server_id must name a server in your team',
  transform: value => toPositiveId(value),
  async validate(value, { args }) {
    const teamId = toPositiveId(args[0] ?? '')
    if (!isPositiveId(teamId))
      throw new TypeError('TeamServer needs the team id: TeamServer:<teamId>')
    if (!isPositiveId(value))
      return 'server_id must name a server in your team'

    const server = await Server.where('id', value).where('team_id', teamId).first()
    return server ? true : 'server_id must name a server in your team'
  },
})

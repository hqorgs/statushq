import { Action } from '@stacksjs/actions'
import { handleMonitorsRequest } from '../../Hq/monitors'

/**
 * GET /api/v1/monitors, read with an app's read key: the team's monitors,
 * recent check samples, and incidents (`@stacksjs/hq/client` + desktop app).
 */
export default new Action({
  name: 'MonitorsAction',
  description: 'Report monitors and recent uptime checks for a connected app',

  async handle(request) {
    return handleMonitorsRequest(request.headers)
  },
})

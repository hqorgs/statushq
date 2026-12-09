import { Action } from '@stacksjs/actions/runtime'
import { healthResponse } from '../Support/health'
import { migrationStatus } from '../Support/migrations'

export default new Action({
  name: 'HealthAction',
  description: 'Readiness health probe with schema migration status',
  method: 'GET',
  apiResponse: false,

  async handle() {
    return healthResponse({ extra: { migrations: await migrationStatus() } })
  },
})

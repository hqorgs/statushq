import type { Server } from 'bun'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { regionsConfig } from '../../config/regions'
import EvaluateMonitorConsensus from '../../app/Jobs/EvaluateMonitorConsensus'
import RunUptimeCheck from '../../app/Jobs/RunUptimeCheck'
import CheckResult from '../../app/Models/CheckResult'
import Incident from '../../app/Models/Incident'
import IncidentUpdate from '../../app/Models/IncidentUpdate'
import Monitor from '../../app/Models/Monitor'

// Own team id, as in the other feature files, so concurrent files never share rows.
const TEAM_ID = 90031

async function cleanupTeamFixtures(): Promise<void> {
  for (const monitor of await Monitor.where('team_id', TEAM_ID).get()) {
    for (const incident of await Incident.where('monitor_id', monitor.id).get()) {
      for (const update of await IncidentUpdate.where('incident_id', incident.id).get())
        await update.delete()
      await incident.delete()
    }
    for (const result of await CheckResult.where('monitor_id', monitor.id).get())
      await result.delete()
    await monitor.delete()
  }
}

/**
 * With one region reporting (production today), a first failure is held and
 * re-checked at once instead of paging. Tests run the queue inline, so the
 * re-check the consensus pass dispatches has already run when it returns.
 */
describe('single-location failures are confirmed before alerting (#1)', () => {
  let server: Server | undefined
  const prevConfirmations = regionsConfig.consensus.singleLocationConfirmations
  const prevAllowPrivate = process.env.ALLOW_PRIVATE_MONITOR_TARGETS

  beforeAll(async () => {
    process.env.ALLOW_PRIVATE_MONITOR_TARGETS = 'true'
    regionsConfig.consensus.singleLocationConfirmations = 2
    await cleanupTeamFixtures()
  })

  afterAll(() => {
    regionsConfig.consensus.singleLocationConfirmations = prevConfirmations
    if (prevAllowPrivate === undefined)
      delete process.env.ALLOW_PRIVATE_MONITOR_TARGETS
    else
      process.env.ALLOW_PRIVATE_MONITOR_TARGETS = prevAllowPrivate
  })

  afterEach(async () => {
    server?.stop()
    server = undefined
    await cleanupTeamFixtures()
  })

  async function monitorAgainst(answers: number[]) {
    let call = 0
    server = Bun.serve({
      port: 0,
      fetch: () => {
        const status = answers[Math.min(call++, answers.length - 1)]!
        return new Response(status === 200 ? 'OK' : 'Internal Server Error', { status })
      },
    })
    return await Monitor.create({
      teamId: TEAM_ID,
      name: 'Single-location confirmation test',
      url: `http://localhost:${server.port}/`,
      type: 'uptime',
      checkIntervalSeconds: 60,
      enabled: true,
      status: 'up',
    })
  }

  test('one failure holds the monitor up and re-checks it', async () => {
    const monitor = await monitorAgainst([500, 200])

    await RunUptimeCheck.handle({ monitorId: monitor.id })
    await EvaluateMonitorConsensus.handle({})

    expect((await Monitor.find(monitor.id))!.status).toBe('up')
    expect((await Incident.where('monitor_id', monitor.id).get()).length).toBe(0)
    // The failing check plus the re-check the consensus pass dispatched.
    expect((await CheckResult.where('monitor_id', monitor.id).get()).length).toBe(2)

    // The re-check passed, so the next pass leaves it up with nothing to report.
    await EvaluateMonitorConsensus.handle({})
    expect((await Monitor.find(monitor.id))!.status).toBe('up')
    expect((await Incident.where('monitor_id', monitor.id).get()).length).toBe(0)
  })

  test('a failing re-check confirms the outage and opens one incident', async () => {
    const monitor = await monitorAgainst([500])

    await RunUptimeCheck.handle({ monitorId: monitor.id })
    await EvaluateMonitorConsensus.handle({})
    expect((await Monitor.find(monitor.id))!.status).toBe('up')

    await EvaluateMonitorConsensus.handle({})
    expect((await Monitor.find(monitor.id))!.status).toBe('down')
    const incidents = await Incident.where('monitor_id', monitor.id).get()
    expect(incidents.length).toBe(1)
    expect(incidents[0]!.status).toBe('investigating')
  })
})

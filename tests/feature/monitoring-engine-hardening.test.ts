import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import IngestRegionResultsAction from '../../app/Actions/Regions/IngestRegionResultsAction'
import EvaluateMonitorConsensus from '../../app/Jobs/EvaluateMonitorConsensus'
import RunAiCheck from '../../app/Jobs/RunAiCheck'
import RunUptimeCheck from '../../app/Jobs/RunUptimeCheck'
import { coerceHealthReport } from '../../app/lib/appHealth'
import { evaluateAssertion, getJsonPath } from '../../app/lib/assertionEval'
import AiCheck from '../../app/Models/AiCheck'
import CheckResult from '../../app/Models/CheckResult'
import Incident from '../../app/Models/Incident'
import IncidentUpdate from '../../app/Models/IncidentUpdate'
import Monitor from '../../app/Models/Monitor'
import { CONSENSUS_TYPES, regionsConfig } from '../../config/regions'

const TEAM_ID = 90094

async function cleanup(): Promise<void> {
  for (const monitor of await Monitor.where('team_id', TEAM_ID).get()) {
    for (const r of await CheckResult.where('monitor_id', monitor.id).get())
      await r.delete()
    for (const inc of await Incident.where('monitor_id', monitor.id).get()) {
      for (const upd of await IncidentUpdate.where('incident_id', inc.id).get())
        await upd.delete()
      await inc.delete()
    }
    for (const ac of await AiCheck.where('monitor_id', monitor.id).get())
      await ac.delete()
    await monitor.delete()
  }
}

describe('Monitoring engine hardening', () => {
  beforeEach(cleanup)
  afterEach(cleanup)

  test('CONSENSUS_TYPES includes performance monitors', () => {
    expect(CONSENSUS_TYPES).toContain('performance')
  })

  test('assertionEval rejects non-numeric coercion (blank string, null, boolean, object) and prototype traversal', () => {
    expect(getJsonPath('{"a":1}', '__proto__')).toBeUndefined()
    expect(getJsonPath('{"a":1}', 'constructor')).toBeUndefined()
    expect(getJsonPath('{"a":1}', 'toString')).toBeUndefined()

    const emptyStr = evaluateAssertion(
      { target: 'body', property: 'val', compare: 'lt', expected: '5' },
      { statusCode: 200, headers: {}, body: JSON.stringify({ val: '' }), responseTimeMs: 10 },
    )
    expect(emptyStr).toBe(false)

    const nullVal = evaluateAssertion(
      { target: 'body', property: 'val', compare: 'lt', expected: '5' },
      { statusCode: 200, headers: {}, body: JSON.stringify({ val: null }), responseTimeMs: 10 },
    )
    expect(nullVal).toBe(false)

    const boolVal = evaluateAssertion(
      { target: 'body', property: 'val', compare: 'lt', expected: '5' },
      { statusCode: 200, headers: {}, body: JSON.stringify({ val: false }), responseTimeMs: 10 },
    )
    expect(boolVal).toBe(false)

    const validNum = evaluateAssertion(
      { target: 'body', property: 'val', compare: 'lt', expected: '5' },
      { statusCode: 200, headers: {}, body: JSON.stringify({ val: 3 }), responseTimeMs: 10 },
    )
    expect(validNum).toBe(true)
  })

  test('coerceHealthReport does not hijack generic { status: "ok", available: true } as mail health', () => {
    expect(coerceHealthReport({ status: 'ok', available: true })).toBeNull()
    expect(coerceHealthReport({ available: false, stale: true })).not.toBeNull()
  })

  test('EvaluateMonitorConsensus deduplicates incidents across down -> degraded -> down and resolves all on recovery', async () => {
    const monitor = await Monitor.create({
      teamId: TEAM_ID,
      name: 'Consensus Flapping Monitor',
      url: 'https://example.com',
      type: 'performance',
      status: 'up',
      enabled: true,
    })

    const region = regionsConfig.regions[0] || 'default'
    const t1 = new Date(Date.now() - 3000).toISOString()
    await CheckResult.create({
      monitor_id: monitor.id,
      status: 'down',
      region,
      message: 'HTTP 500',
      checkedAt: t1,
    })

    await EvaluateMonitorConsensus.handle()
    let open = await Incident.where('monitor_id', monitor.id).where('status', '!=', 'resolved').get()
    expect(open.length).toBe(1)

    // Repeat consensus tick with no new vote -> consecutive_failures must NOT inflate
    const mAfterFirst = await Monitor.find(monitor.id)
    const failuresAfterFirst = Number((mAfterFirst as any)?.consecutive_failures ?? 0)
    await EvaluateMonitorConsensus.handle()
    const mAfterRepeat = await Monitor.find(monitor.id)
    expect(Number((mAfterRepeat as any)?.consecutive_failures ?? 0)).toBe(failuresAfterFirst)

    // Transition down -> degraded -> down should reuse the open consensus incident
    const t2 = new Date(Date.now() - 2000).toISOString()
    await CheckResult.create({
      monitor_id: monitor.id,
      status: 'degraded',
      region,
      message: 'Slow response',
      checkedAt: t2,
    })
    await EvaluateMonitorConsensus.handle()

    const t3 = new Date(Date.now() - 1000).toISOString()
    await CheckResult.create({
      monitor_id: monitor.id,
      status: 'down',
      region,
      message: 'HTTP 502',
      checkedAt: t3,
    })
    await EvaluateMonitorConsensus.handle()

    open = await Incident.where('monitor_id', monitor.id).where('status', '!=', 'resolved').get()
    expect(open.length).toBe(1)

    // Recover -> resolves the open consensus incident
    const t4 = new Date(Date.now()).toISOString()
    await CheckResult.create({
      monitor_id: monitor.id,
      status: 'up',
      region,
      message: 'HTTP 200',
      checkedAt: t4,
    })
    await EvaluateMonitorConsensus.handle()

    open = await Incident.where('monitor_id', monitor.id).where('status', '!=', 'resolved').get()
    expect(open.length).toBe(0)
  })

  test('IngestRegionResultsAction does not advance last_checked_at, clamps checked_at, and rejects >500 items', async () => {
    const prevSecret = process.env.REGIONAL_INGEST_TOKEN
    const prevRegions = [...regionsConfig.regions]
    const prevWorker = process.env.WORKER_REGION
    process.env.REGIONAL_INGEST_TOKEN = 'test-region-secret-for-unit'
    process.env.WORKER_REGION = 'us-east'
    regionsConfig.regions.splice(0, regionsConfig.regions.length, 'us-east', 'eu-west')

    try {
      const monitor = await Monitor.create({
        teamId: TEAM_ID,
        name: 'Region Ingest Test',
        url: 'https://example.com',
        type: 'uptime',
        status: 'up',
        enabled: true,
        lastCheckedAt: '2025-01-01T00:00:00.000Z',
      })

      // Oversized batch (>500) must be rejected with 422
      const tooMany = Array.from({ length: 501 }, () => ({ monitor_id: monitor.id, status: 'up' }))
      const oversizedReq = {
        get: (k: string) => (k === 'token' ? 'test-region-secret-for-unit' : undefined),
        text: async () => JSON.stringify({ region: 'eu-west', results: tooMany }),
      } as any
      const oversizedRes = await IngestRegionResultsAction.handle(oversizedReq)
      expect(oversizedRes.status).toBe(422)

      // Skewed future checked_at (+1 year) must be clamped within +/-60s and last_checked_at must remain unchanged
      const futureIso = new Date(Date.now() + 365 * 86_400_000).toISOString()
      const validReq = {
        get: (k: string) => (k === 'token' ? 'test-region-secret-for-unit' : undefined),
        text: async () => JSON.stringify({
          region: 'eu-west',
          results: [{ monitor_id: monitor.id, status: 'up', checked_at: futureIso }],
        }),
      } as any
      const validRes = await IngestRegionResultsAction.handle(validReq)
      expect(validRes.status).toBe(200)

      const refreshed = await Monitor.find(monitor.id)
      expect((refreshed as any)?.last_checked_at).toBe('2025-01-01T00:00:00.000Z')

      const stored = await CheckResult.where('monitor_id', monitor.id).get()
      expect(stored.length).toBe(1)
      const storedMs = Date.parse(String((stored[0] as any).checked_at))
      expect(Math.abs(storedMs - Date.now())).toBeLessThanOrEqual(65_000)
    }
    finally {
      regionsConfig.regions.splice(0, regionsConfig.regions.length, ...prevRegions)
      if (prevSecret === undefined)
        delete process.env.REGIONAL_INGEST_TOKEN
      else
        process.env.REGIONAL_INGEST_TOKEN = prevSecret
      if (prevWorker === undefined)
        delete process.env.WORKER_REGION
      else
        process.env.WORKER_REGION = prevWorker
    }
  })

  test('RunUptimeCheck and RunAiCheck block cloud metadata and file:// targets when ALLOW_PRIVATE_MONITOR_TARGETS is unset', async () => {
    const prevAllow = process.env.ALLOW_PRIVATE_MONITOR_TARGETS
    delete process.env.ALLOW_PRIVATE_MONITOR_TARGETS
    try {
      const ssrfMonitor = await Monitor.create({
        teamId: TEAM_ID,
        name: 'SSRF Uptime',
        url: 'http://169.254.169.254/latest/meta-data/',
        type: 'uptime',
        status: 'up',
        enabled: true,
      })
      await RunUptimeCheck.handle({ monitorId: ssrfMonitor.id })
      const uptimeResults = await CheckResult.where('monitor_id', ssrfMonitor.id).get()
      expect(uptimeResults.length).toBe(1)
      expect(uptimeResults[0]!.status).toBe('down')

      const fileMonitor = await Monitor.create({
        teamId: TEAM_ID,
        name: 'File AI',
        url: 'file:///etc/passwd',
        type: 'ai_check',
        status: 'up',
        enabled: true,
      })
      const aiCheck = await AiCheck.create({
        monitor_id: fileMonitor.id,
        prompt: 'Is this healthy?',
      })
      await RunAiCheck.handle({ monitorId: fileMonitor.id, aiCheckId: aiCheck.id })
      const updatedAi = await AiCheck.find(aiCheck.id)
      expect(Boolean((updatedAi as any)?.last_passed)).toBe(false)
      expect(String((updatedAi as any)?.last_result ?? '')).toContain('unreachable')
    }
    finally {
      if (prevAllow !== undefined)
        process.env.ALLOW_PRIVATE_MONITOR_TARGETS = prevAllow
    }
  })
})

import process from 'node:process'
import { log } from '@stacksjs/logging'
import { Job } from '@stacksjs/queue'
import { evaluateLoadedAssertions, loadMonitorAssertions } from '../Support/evaluateAssertions'
import { isExpectedStatus, monitorRequest, unexpectedStatusMessage } from '../lib/httpRequest'
import { applyLatencyThreshold, configNumber, parseMonitorConfig } from '../lib/monitorConfig'
import CheckResult from '../Models/CheckResult'
import Monitor from '../Models/Monitor'
import { broadcastMonitorUpdate } from '../Realtime/broadcastMonitorUpdate'
import { fetchPublicMonitorUrl } from '../Support/outbound'

/**
 * Runs a single HTTP uptime check for one monitor and records the result as
 * a region-tagged CheckResult. Dispatched per-monitor by DispatchDueChecks,
 * which runs on the scheduler every minute and fans out only the monitors
 * whose checkIntervalSeconds has elapsed.
 *
 * It does NOT set the monitor's status or open/resolve incidents itself —
 * that is decided centrally by EvaluateMonitorConsensus from cross-region
 * agreement, so a single region's blip can't page anyone.
 */
const MAX_ASSERTION_BODY_BYTES = 1024 * 1024

async function readResponseTextBounded(response: Response, maxBytes: number): Promise<string> {
  if (!response.body)
    return (await response.text().catch(() => '')).slice(0, maxBytes)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (!value)
        continue
      const remaining = maxBytes - bytes
      if (value.byteLength >= remaining) {
        text += decoder.decode(value.subarray(0, remaining), { stream: false })
        await reader.cancel().catch(() => {})
        break
      }
      bytes += value.byteLength
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  }
  catch {
    return text
  }
}

export default new Job({
  name: 'RunUptimeCheck',
  description: 'Run an HTTP uptime check for a single monitor',
  queue: 'checks',
  tries: 2,
  backoff: 10,
  timeout: 30,

  async handle(payload: { monitorId: number }) {
    const { monitorId } = payload

    const monitor = await Monitor.find(monitorId)
    if (!monitor) {
      log.warn(`[job] RunUptimeCheck: monitor ${monitorId} not found`)
      return
    }

    const startedAt = performance.now()
    let status: 'up' | 'down' | 'degraded' = 'down'
    let statusCode: number | undefined
    let message = ''

    // SSRF guard: only ever fetch http/https. monitor.url is user-supplied and
    // Bun's fetch honors file:/data:/blob: schemes, so an unguarded fetch turns
    // a monitor into a local-file/SSRF read whose contents land in CheckResult.
    let allowed = false
    try {
      const scheme = new URL(monitor.url).protocol
      allowed = scheme === 'http:' || scheme === 'https:'
    }
    catch { allowed = false }

    if (!allowed) {
      const checkedAt = new Date().toISOString()
      await CheckResult.create({
        monitor_id: monitor.id,
        status: 'down',
        responseTimeMs: 0,
        statusCode: 0,
        message: 'Invalid monitor URL: only http/https targets are supported',
        metadata: JSON.stringify({}),
        region: process.env.WORKER_REGION || 'default',
        checkedAt: checkedAt,
      })
      await monitor.update({ last_checked_at: checkedAt })
      void broadcastMonitorUpdate(monitor.id)
      return
    }

    // The request and the statuses that count as up come from the monitor's
    // config (app/lib/httpRequest.ts): a GET that is up on 2xx/3xx unless it
    // says otherwise, e.g. a POST whose healthy answer is a 404.
    const cfg = parseMonitorConfig(monitor.config)
    const request = monitorRequest(cfg)

    try {
      const response = await fetchPublicMonitorUrl(monitor.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
      }, { allowHttp: true, maxRedirects: 5, timeoutMs: 15_000, maxBytes: MAX_ASSERTION_BODY_BYTES })
      statusCode = response.status
      status = isExpectedStatus(cfg, response.status) ? 'up' : 'down'
      message = status === 'up' ? 'OK' : unexpectedStatusMessage(cfg, response.status)

      // Assertions only run when the base HTTP check already passed. Load the
      // monitor's assertions first so checks with no assertions never buffer
      // arbitrary response bodies into RAM, and cap body reads at 1 MiB when
      // assertions are present.
      if (status === 'up') {
        const assertions = await loadMonitorAssertions(monitor.id)
        if (assertions.length === 0) {
          await response.body?.cancel().catch(() => {})
        }
        else {
          const headers: Record<string, string> = {}
          response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value })
          const needsBody = assertions.some((a: any) => !['status_code', 'response_time', 'header'].includes(String(a?.target ?? '')))
          const body = needsBody
            ? await readResponseTextBounded(response, MAX_ASSERTION_BODY_BYTES)
            : (await response.body?.cancel().catch(() => {}), '')

          const evaluation = evaluateLoadedAssertions(assertions, {
            statusCode: response.status,
            headers,
            body,
            responseTimeMs: Math.round(performance.now() - startedAt),
          })

          if (!evaluation.passed) {
            status = 'down'
            message = evaluation.failures.join('; ')
          }
        }
      }
      else {
        await response.body?.cancel().catch(() => {})
      }
    }
    catch (error) {
      status = 'down'
      message = error instanceof Error ? error.message : String(error)
    }

    const responseTimeMs = Math.round(performance.now() - startedAt)
    const checkedAt = new Date().toISOString()

    // Slow-but-serving: a reachable endpoint over the latency threshold is
    // reported 'degraded' (config `latencyThresholdMs`, 0 disables), which
    // EvaluateMonitorConsensus propagates to the monitor's status.
    const latencyThresholdMs = configNumber(cfg, 'latencyThresholdMs', 0)
    const degraded = applyLatencyThreshold(status, responseTimeMs, latencyThresholdMs)
    if (degraded !== status) {
      status = degraded
      message = `Slow response: ${responseTimeMs}ms (threshold ${latencyThresholdMs}ms)`
    }

    await CheckResult.create({
      monitor_id: monitor.id,
      status,
      responseTimeMs: responseTimeMs,
      statusCode: statusCode ?? 0,
      message,
      metadata: JSON.stringify({}),
      region: process.env.WORKER_REGION || 'default',
      checkedAt: checkedAt,
    })

    // Status + incident transitions are owned centrally by
    // EvaluateMonitorConsensus (cross-region agreement). This job only records
    // this region's observation as the CheckResult above and advances
    // last_checked_at so DispatchDueChecks keeps scheduling it.
    await monitor.update({ last_checked_at: checkedAt })
    // Push this check outcome to the live-status broadcaster so the
    // dashboard updates sub-second. Fire-and-forget; a no-op unless
    // Redis fan-out is enabled (the poller is the fallback).
    void broadcastMonitorUpdate(monitor.id)
  },
})

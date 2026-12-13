import { connect } from 'node:net'
import process from 'node:process'
import { URL } from 'node:url'
import { log } from '@stacksjs/logging'
import { Job } from '@stacksjs/queue'
import CheckResult from '../Models/CheckResult'
import { openIncident } from '../lib/maintenance'
import Monitor from '../Models/Monitor'
import PortScanResult from '../Models/PortScanResult'
import { broadcastMonitorUpdate } from '../Realtime/broadcastMonitorUpdate'
import Incident from '../Models/Incident'
import IncidentUpdate from '../Models/IncidentUpdate'
import { assertPublicMonitorHost } from '../Support/outbound'

const WELL_KNOWN_RANGE_END = 1024
const FULL_RANGE_END = 65535
const CONCURRENCY = 100
const CONNECT_TIMEOUT_MS = 2000

function checkPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: CONNECT_TIMEOUT_MS })
    const finish = (open: boolean): void => {
      socket.destroy()
      resolve(open)
    }
    socket.on('connect', () => finish(true))
    socket.on('timeout', () => finish(false))
    socket.on('error', () => finish(false))
  })
}

async function scanPorts(host: string, ports: number[]): Promise<number[]> {
  const open: number[] = []
  for (let i = 0; i < ports.length; i += CONCURRENCY) {
    const batch = ports.slice(i, i + CONCURRENCY)
    const results = await Promise.all(batch.map(port => checkPort(host, port)))
    results.forEach((isOpen, idx) => { if (isOpen) open.push(batch[idx]!) })
  }
  return open
}

/**
 * Scans a configurable port range and alerts when an expected port goes
 * down or an unexpected port appears — surfacing both "the database port I
 * meant to firewall is open to the world" and "the API I depend on somehow
 * stopped listening" cases.
 *
 * Config (monitor.config JSON): { expectedPorts?: number[], fullScan?: bool }.
 * Default range is well-known ports (1-1024) plus any explicitly expected
 * ports; scanning the full 65535 is opt-in (fullScan: true) given the cost
 * — at CONCURRENCY=100 and a 2s timeout, a full scan is still a couple of
 * minutes even when every port is closed (the worst case, since a closed
 * port has to wait out the timeout).
 */
export default new Job({
  name: 'RunPortScan',
  description: 'Scan a monitor\'s host for open ports',
  queue: 'crawls', // shares the "expensive, infrequent" queue with RunCrawl
  tries: 1,
  timeout: 300,

  async handle(payload: { monitorId: number }) {
    const monitor = await Monitor.find(payload.monitorId)
    if (!monitor) {
      log.warn(`[job] RunPortScan: monitor ${payload.monitorId} not found`)
      return
    }

    const startedAt = performance.now()

    let host = monitor.url
    try {
      host = new URL(monitor.url).hostname
    }
    catch {
      // bare hostname, no scheme
    }

    let config: { expectedPorts?: number[], fullScan?: boolean } = {}
    try {
      config = monitor.config ? JSON.parse(monitor.config) : {}
    }
    catch {
      // malformed config JSON — fall back to defaults
    }

    const checkedAt = new Date().toISOString()
    try {
      const validated = await assertPublicMonitorHost(host)
      host = validated.host
    }
    catch (error) {
      await CheckResult.create({
        monitor_id: monitor.id,
        status: 'down',
        responseTimeMs: Math.round(performance.now() - startedAt),
        statusCode: 0,
        message: `Invalid port scan target: ${error instanceof Error ? error.message : String(error)}`,
        metadata: JSON.stringify({ host: monitor.url }),
        region: process.env.WORKER_REGION || 'default',
        checkedAt,
      })
      await monitor.update({ status: 'down', last_checked_at: checkedAt })
      void broadcastMonitorUpdate(monitor.id)
      return
    }

    const expectedPorts = (Array.isArray(config.expectedPorts) ? config.expectedPorts : [])
      .map(p => Number(p))
      .filter(p => Number.isInteger(p) && p >= 1 && p <= 65535)
    const rangeEnd = config.fullScan ? FULL_RANGE_END : WELL_KNOWN_RANGE_END
    const rangePorts = Array.from({ length: rangeEnd }, (_, i) => i + 1)
    const portsToScan = [...new Set([...rangePorts, ...expectedPorts])]

    const openPorts = await scanPorts(host, portsToScan)

    await PortScanResult.create({
      monitor_id: monitor.id,
      openPorts: JSON.stringify(openPorts),
      expectedPorts: JSON.stringify(expectedPorts),
      checkedAt,
    })

    const missingExpected = expectedPorts.filter(p => !openPorts.includes(p))
    const unexpectedOpen = openPorts.filter(p => expectedPorts.length > 0 && !expectedPorts.includes(p))

    const openPortScanIncidents = async () =>
      (await Incident.where('monitor_id', monitor.id).where('status', '!=', 'resolved').get())
        .filter((inc: any) => {
          try { return JSON.parse(inc.impacted_checks || '[]')[0]?.type === 'port_scan' }
          catch { return false }
        })

    if (missingExpected.length > 0 || unexpectedOpen.length > 0) {
      const existing = await openPortScanIncidents()
      if (existing.length === 0) {
        const parts: string[] = []
        if (missingExpected.length > 0) parts.push(`Expected port(s) ${missingExpected.join(', ')} closed on ${host}`)
        if (unexpectedOpen.length > 0) parts.push(`Unexpected port(s) ${unexpectedOpen.join(', ')} open on ${host}`)
        await openIncident({
          monitor_id: monitor.id,
          started_at: checkedAt,
          cause: parts.join('; '),
          status: missingExpected.length > 0 ? 'investigating' : 'monitoring',
          impacted_checks: JSON.stringify([{ type: 'port_scan', missingExpected, unexpectedOpen }]),
        })
      }
      log.warn(`[job] RunPortScan: ${monitor.name} - port surface mismatch on ${host}`)
    }
    else {
      const existing = await openPortScanIncidents()
      for (const inc of existing) {
        await inc.update({ status: 'resolved', resolved_at: checkedAt })
        await IncidentUpdate.create({
          incident_id: inc.id,
          message: `Port surface on ${host} matches expected ports again.`,
          status: 'resolved',
          postedAt: checkedAt,
        })
      }
    }

    // A wrong port surface means the host is reachable but misconfigured,
    // so findings map to 'degraded' rather than 'down' (matching the
    // incidents above).
    const findings: string[] = []
    if (missingExpected.length > 0)
      findings.push(`expected port(s) closed: ${missingExpected.join(', ')}`)
    if (unexpectedOpen.length > 0)
      findings.push(`unexpected port(s) open: ${unexpectedOpen.join(', ')}`)

    const status: 'up' | 'degraded' = findings.length > 0 ? 'degraded' : 'up'
    const message = findings.length > 0
      ? findings.join('; ')
      : `Scanned ${portsToScan.length} port(s), ${openPorts.length} open, all as expected`

    await CheckResult.create({
      monitor_id: monitor.id,
      status,
      responseTimeMs: Math.round(performance.now() - startedAt),
      statusCode: 0,
      message,
      metadata: JSON.stringify({ openPorts, missingExpected, unexpectedOpen }),
      region: process.env.WORKER_REGION || 'default',
      checkedAt: checkedAt,
    })

    // last_checked_at must advance on every terminal path - DispatchDueChecks
    // schedules off it, so skipping it would re-dispatch this check every minute.
    const consecutiveFailures = status === 'up' ? 0 : monitor.consecutive_failures + 1
    await monitor.update({ status, last_checked_at: checkedAt, consecutive_failures: consecutiveFailures })
    // Push this check outcome to the live-status broadcaster so the
    // dashboard updates sub-second. Fire-and-forget; a no-op unless
    // Redis fan-out is enabled (the poller is the fallback).
    void broadcastMonitorUpdate(monitor.id)
  },
})

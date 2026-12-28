import { log } from '@stacksjs/logging'
import { Job } from '@stacksjs/queue'
import { consensusStatus, CONSENSUS_TYPES, needsAnotherFailingCheck, regionsConfig } from '../../config/regions'
import CheckResult from '../Models/CheckResult'
import { broadcastMonitorUpdate } from '../Realtime/broadcastMonitorUpdate'
import Incident from '../Models/Incident'
import { isMonitorInMaintenance } from '../lib/maintenance'
import IncidentUpdate from '../Models/IncidentUpdate'
import Monitor from '../Models/Monitor'
import RunHealthCheck from './RunHealthCheck'
import RunPingCheck from './RunPingCheck'
import RunTcpPortCheck from './RunTcpPortCheck'
import RunUptimeCheck from './RunUptimeCheck'

type Status = 'up' | 'down' | 'degraded' | 'unknown'

/**
 * This monitor's currently-open incident that THIS job opened, if any.
 *
 * `impacted_checks.regions` is the ownership marker: this job is the only
 * writer that records which regions voted. A monitor can carry incidents from
 * sources that have nothing to do with cross-region availability — a stale
 * metrics agent, DNS drift, an expiring certificate — and cross-region checks
 * passing says nothing about any of them. Closing one of those here used to
 * hand it straight back to the job that raised it, which re-opened it on its
 * next tick: CheckStaleMetrics and this job flip-flopped monitor 48 every
 * minute for weeks, and 93,864 of production's 96,350 incidents (97%) were
 * that one loop, each pair firing a down + recovered notification at every
 * attached channel.
 */
async function openConsensusIncidents(monitorId: number): Promise<any[]> {
  const candidates = await Incident.where('monitor_id', monitorId)
    .where('status', '!=', 'resolved')
    .orderByDesc('id')
    .get()

  return candidates.filter((incident: any) => {
    try {
      const impacted = JSON.parse(incident.impacted_checks || '[]')
      return Array.isArray(impacted) && impacted.some((entry: any) => Array.isArray(entry?.regions))
    }
    catch {
      return false
    }
  })
}

// Track the newest vote timestamp evaluated per monitor in-process so a single
// failing check on a 5-minute monitor does not accumulate 5-10 consecutive
// failures across every 1-minute consensus tick.
const lastEvaluatedVoteMs = new Map<number, number>()

// The check each consensus type runs, for the immediate re-check that
// confirms a single-location failure ('performance' is the uptime check).
const RECHECK: Record<string, { dispatch: (payload: { monitorId: number }) => Promise<unknown> }> = {
  uptime: RunUptimeCheck,
  performance: RunUptimeCheck,
  ping: RunPingCheck,
  tcp_port: RunTcpPortCheck,
  health: RunHealthCheck,
}

/**
 * Runs every minute on the primary scheduler only (see app/Scheduler.ts).
 *
 * Owns the availability status transition + incident open/resolve that the
 * per-region check jobs (RunUptimeCheck / RunPingCheck / RunTcpPortCheck /
 * RunHealthCheck) used to do inline. Those jobs now only record a
 * region-tagged CheckResult; this job reads the latest fresh result per
 * region and decides the monitor's status from cross-region agreement, so
 * a single region's network blip can no longer open (or resolve) an
 * incident on its own.
 *
 * Single-region behavior is identical to the old inline logic: with one
 * configured region the required-agreement threshold clamps to 1, so the
 * newest check's status wins and transitions fire exactly as before.
 *
 * Deliberately NOT run in more than one region — it only needs to read the
 * shared DB and write the verdict once; running it per region would race.
 */
export default new Job({
  name: 'EvaluateMonitorConsensus',
  description: 'Decide monitor up/down from cross-region agreement and open/resolve incidents',
  queue: 'checks',
  tries: 1,
  timeout: 60,

  async handle() {
    const { regions, consensus } = regionsConfig
    const freshCutoff = new Date(Date.now() - consensus.freshnessSeconds * 1000).toISOString()
    const consensusTypes = new Set<string>(CONSENSUS_TYPES)
    let transitions = 0

    // Only region-based availability monitors are consensus-owned; ssl/dns/
    // domain/etc. keep their own inline status + incident logic.
    const enabled = await Monitor.where('enabled', true).get()
    const monitors = enabled.filter(m => consensusTypes.has(m.type))

    for (const monitor of monitors) {
      // Newest fresh result per region (desc order → first seen per region is
      // newest). id is the tiebreak so two checks in the same millisecond
      // still resolve to the genuinely-latest insertion.
      const recent = await CheckResult.where('monitor_id', monitor.id)
        .where('checked_at', '>=', freshCutoff)
        .orderBy('checked_at', 'desc')
        .orderBy('id', 'desc')
        .get()

      const latestByRegion = new Map<string, any>()
      for (const r of recent) {
        const region = r.region || 'default'
        if (!latestByRegion.has(region))
          latestByRegion.set(region, r)
      }

      // Count only configured regions. (`regions` already contains 'default'
      // for the single-box case — see parseRegions — so an unregioned worker's
      // votes are kept there without a special case.) The previous
      // `|| regions.includes('default')` term was a per-monitor constant: when
      // 'default' happened to be configured it disabled the filter entirely and
      // let votes from *unconfigured* regions through. If the config lists
      // regions no worker uses (mis-set env), the fallback below still keeps us
      // from blinding ourselves.
      const configured = [...latestByRegion.entries()]
        .filter(([region]) => regions.includes(region))
        .map(([, r]) => r)
      const votes = configured.length > 0 ? configured : [...latestByRegion.values()]

      // No fresh data anywhere → leave status untouched. Never resolve an
      // incident on silence (that's a worker outage, not a recovery).
      if (votes.length === 0)
        continue

      const next: Status = consensusStatus(votes.map(r => r.status), consensus.minRegionsToConfirm)

      const prev = monitor.status

      // Maintenance windows (stacksjs/status#1): a covered monitor is expected
      // to fail during announced work, so skip its verdict entirely - don't
      // flip status, count a failure, open/resolve an incident, or page.
      // Leaving the status untouched means that if the monitor is still failing
      // when the window closes, the normal prev->down transition fires and
      // opens an incident as usual (see docs/operate/maintenance.md).
      if (await isMonitorInMaintenance(monitor.id))
        continue

      // Maintain consecutive_failures here — this job is the single writer of a
      // consensus monitor's verdict, so counting failures anywhere else (e.g.
      // per-region in the check jobs) would double-count across regions and
      // race. Without this the counter stays 0 forever and DispatchDueChecks'
      // backoff never engages, so a long-down monitor is re-probed at full
      // frequency indefinitely. 'up' resets; anything else (down/degraded)
      // increments. Persist it even when the status itself hasn't changed (a
      // monitor that stays down must keep accumulating) — but skip the write
      // when nothing moved, to avoid a write per monitor per tick when healthy.
      const newestVoteMs = votes.reduce((max, r) => {
        const ts = new Date(r.checked_at || r.created_at || 0).getTime()
        return Number.isFinite(ts) && ts > max ? ts : max
      }, 0)
      const prevVoteMs = lastEvaluatedVoteMs.get(monitor.id) ?? 0
      const hasNewVote = newestVoteMs > prevVoteMs
      if (newestVoteMs > 0)
        lastEvaluatedVoteMs.set(monitor.id, newestVoteMs)

      // One location cannot tell an outage from its own lost packet. With
      // fewer than two regions reporting, a first failure is held (status,
      // failure count and incidents untouched) and the monitor is re-checked
      // at once; the next failing check confirms it. Only a new vote
      // dispatches, so a slow re-check is not queued again every tick.
      const deciding = votes[0]?.region || 'default'
      const fromDeciding = recent.filter(r => (r.region || 'default') === deciding).map(r => String(r.status))
      if (needsAnotherFailingCheck(next, prev, votes.length, fromDeciding, consensus.singleLocationConfirmations)) {
        const recheck = RECHECK[monitor.type]
        if (hasNewVote && recheck) {
          await recheck.dispatch({ monitorId: monitor.id })
          log.info(`[job] EvaluateMonitorConsensus: ${monitor.name} failed from ${deciding} only, re-checking before alerting`)
        }
        continue
      }

      const currentFailures = monitor.consecutive_failures || 0
      const nextFailures = next === 'up'
        ? 0
        : (hasNewVote || prev !== next) ? currentFailures + 1 : currentFailures
      if (next !== prev || nextFailures !== currentFailures)
        await monitor.update({ status: next, consecutive_failures: nextFailures })

      if (next === 'up') {
        const stillOpen = await openConsensusIncidents(monitor.id)

        for (const openInc of stillOpen) {
          const resolvedAt = new Date().toISOString()
          await openInc.update({ status: 'resolved', resolved_at: resolvedAt })
          await IncidentUpdate.create({
            incident_id: openInc.id,
            message: 'Monitor recovered - checks are passing across regions again.',
            status: 'resolved',
            postedAt: resolvedAt,
          })

          if (prev !== 'down')
            log.info(`[job] EvaluateMonitorConsensus: reclaimed orphaned incident #${openInc.id} on ${monitor.name}`)
        }
      }

      if (next === prev)
        continue

      void broadcastMonitorUpdate(monitor.id)

      if (prev !== 'down' && next === 'down') {
        const alreadyOpen = await openConsensusIncidents(monitor.id)
        if (alreadyOpen.length === 0) {
          const downRegions = votes.filter(r => r.status === 'down').map(r => r.region || 'default')
          const sample = votes.find(r => r.status === 'down')
          const detail = sample?.message ? `${sample.message} - ` : ''
          await Incident.create({
            monitor_id: monitor.id,
            startedAt: new Date().toISOString(),
            cause: `${detail}down from ${downRegions.length}/${votes.length} region(s): ${downRegions.join(', ')}`,
            status: 'investigating',
            impactedChecks: JSON.stringify([{ type: monitor.type, regions: downRegions }]),
          })
          transitions++
          log.warn(`[job] EvaluateMonitorConsensus: ${monitor.name} DOWN (consensus: ${downRegions.join(', ')})`)
        }
      }
      else if (prev === 'down' && next === 'up') {
        // The incident itself was already resolved by the state-reconcile
        // above, which covers this edge and the orphan case alike.
        transitions++
        log.info(`[job] EvaluateMonitorConsensus: ${monitor.name} recovered`)
      }
    }

    if (transitions > 0)
      log.debug(`[job] EvaluateMonitorConsensus: ${transitions} status transition(s)`)
  },
})

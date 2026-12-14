import type { CLI } from '@stacksjs/types'
import process from 'node:process'
import { ExitCode } from '@stacksjs/types'
import { probes, recommendedMonitorRegions, type Probe } from '../../config/probes'
import {
  destroyGcpProbe,
  ensureGcpProbeFirewalls,
  ensureGcloudReady,
  fetchRegionFleetStatus,
  listGcpProbes,
  planGcpReconciliation,
  provisionGcpProbe,
  resolveGcpProject,
  syncGcpProbe,
} from '../Support/gcpProbes'

/**
 * `buddy deploy:probes` - reconcile the running multi-region probe fleet to
 * `config/probes.ts`.
 *
 * Supports:
 *   - GCP Compute Engine (`provider: 'gcp'`, default): tiny `e2-micro` push-probe
 *     VMs managed via `gcloud` (installable via `pantry install -g gcloud`).
 *   - Hetzner Cloud (`provider: 'hetzner'`): legacy worker-role boxes via HCLOUD_TOKEN.
 *
 * Usage:
 *   ./buddy deploy:probes --dry-run                     # preview GCP/Hetzner plan
 *   ./buddy deploy:probes --yes                         # reconcile fleet
 *   ./buddy deploy:probes --yes --gcp-project my-gcp-id # explicit GCP project
 *   ./buddy deploy:probes --sync                        # push latest region-probe.ts to running GCP VMs
 *   ./buddy deploy:probes --status                      # query primary /api/regions/<token>/status
 */
interface DeployProbesOptions {
  dryRun: boolean
  yes: boolean
  gcpProject?: string
  sync: boolean
  status: boolean
  network?: string
}

const HCLOUD_API = 'https://api.hetzner.cloud/v1'
const PROJECT = 'statushq'

interface HetznerServer {
  id: number
  name: string
  labels: Record<string, string>
  public_net?: { ipv4?: { ip?: string } }
}

function primaryUrl(): string {
  const raw = process.env.PRIMARY_URL || process.env.APP_URL || 'https://statushq.org'
  return raw.replace(/\/+$/, '')
}

function ingestToken(): string {
  return String(process.env.REGIONAL_INGEST_TOKEN || '').trim()
}

function hetznerToken(): string {
  const t = process.env.HCLOUD_TOKEN || process.env.HETZNER_API_TOKEN
  if (!t) {
    console.error('✗ HCLOUD_TOKEN is not set - cannot reconcile Hetzner probes.')
    process.exit(ExitCode.FatalError)
  }
  return t
}

async function hcloud<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${HCLOUD_API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${hetznerToken()}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  if (!res.ok && res.status !== 404) {
    const body = await res.text().catch(() => '')
    throw new Error(`Hetzner ${init?.method ?? 'GET'} ${path} -> ${res.status}: ${body}`)
  }
  return (await res.json().catch(() => ({}))) as T
}

async function runningHetznerProbes(): Promise<HetznerServer[]> {
  const selector = encodeURIComponent(`app=${PROJECT},role=probe`)
  const { servers } = await hcloud<{ servers: HetznerServer[] }>(`/servers?label_selector=${selector}`)
  return servers ?? []
}

async function destroyHetznerProbe(server: HetznerServer, dryRun: boolean): Promise<void> {
  const ip = server.public_net?.ipv4?.ip ?? '?'
  if (dryRun) {
    console.log(`  [dry-run] would DECOMMISSION Hetzner ${server.name} (${ip}, id ${server.id})`)
    return
  }
  console.log(`  Decommissioning Hetzner ${server.name} (${ip})...`)
  await hcloud(`/servers/${server.id}`, { method: 'DELETE' })
  console.log(`  ✓ Destroyed ${server.name}`)
}

async function provisionHetznerProbe(probe: Probe, dryRun: boolean): Promise<void> {
  const size = probe.size ?? 'micro'
  const cmd = `STATUS_DEPLOY_ROLE=worker HCLOUD_LOCATION=${probe.location} WORKER_REGION=${probe.region} ./buddy deploy --prod --yes`
  if (dryRun) {
    console.log(`  [dry-run] would PROVISION Hetzner ${probe.region} (${probe.location}, ${size}) via: ${cmd}`)
    return
  }
  console.log(`  Provisioning Hetzner probe ${probe.region} (${probe.location})...`)
  const proc = Bun.spawn(['sh', '-c', cmd], {
    cwd: process.cwd(),
    env: { ...process.env, STATUS_DEPLOY_ROLE: 'worker', HCLOUD_LOCATION: probe.location, WORKER_REGION: probe.region, PROBE_SIZE: size },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const code = await proc.exited
  if (code !== 0)
    throw new Error(`worker deploy for ${probe.region} exited ${code}`)
  console.log(`  ✓ Provisioned ${probe.region}`)
}

async function reconcileGcpFleet(gcpProbes: Probe[], options: DeployProbesOptions): Promise<void> {
  const { version, account } = await ensureGcloudReady()
  const project = await resolveGcpProject(options.gcpProject)
  console.log(`GCP: ${version} | account: ${account} | project: ${project}`)

  const token = ingestToken()
  const url = primaryUrl()
  const running = await listGcpProbes(project)
  const plan = planGcpReconciliation(gcpProbes, running)

  console.log(
    `GCP probe fleet: ${gcpProbes.length} declared, ${running.length} running `
    + `(${plan.toProvision.length} to provision, ${plan.toRecreate.length} to recreate, ${plan.toDestroy.length} to decommission, ${plan.toKeep.length} healthy).`,
  )

  for (const vm of plan.toDestroy)
    console.log(`  -> decommission ${vm.name} (region ${vm.region || '?'}, zone ${vm.zone})`)
  for (const item of plan.toRecreate)
    console.log(`  -> recreate ${item.existing.name} (${item.reason})`)
  for (const p of plan.toProvision)
    console.log(`  -> provision ${p.region} (${p.location}, ${p.machineType || 'e2-micro'}${p.description ? ` - ${p.description}` : ''})`)

  const destructiveCount = plan.toDestroy.length + plan.toRecreate.length
  if (destructiveCount > 0 && !options.yes && !options.dryRun) {
    console.error(`✗ Refusing to destroy/recreate ${destructiveCount} GCP probe VM(s) without --yes. Re-run with --yes or --dry-run.`)
    process.exit(ExitCode.FatalError)
  }

  const needsToken = !options.dryRun && (plan.toProvision.length > 0 || plan.toRecreate.length > 0 || (options.sync && plan.toKeep.length > 0))
  if (needsToken && !token) {
    console.error('✗ REGIONAL_INGEST_TOKEN is required to provision or sync GCP probes. Set it in the environment or decrypt .env.production.')
    process.exit(ExitCode.FatalError)
  }

  if (plan.toProvision.length > 0 || plan.toRecreate.length > 0)
    await ensureGcpProbeFirewalls(project, { dryRun: options.dryRun, network: options.network })

  for (const vm of plan.toDestroy)
    await destroyGcpProbe(vm, { project, dryRun: options.dryRun })

  for (const item of plan.toRecreate) {
    await destroyGcpProbe(item.existing, { project, dryRun: options.dryRun })
    await provisionGcpProbe(item.probe, {
      project,
      primaryUrl: url,
      ingestToken: token,
      dryRun: options.dryRun,
      network: options.network,
    })
  }

  for (const probe of plan.toProvision) {
    await provisionGcpProbe(probe, {
      project,
      primaryUrl: url,
      ingestToken: token,
      dryRun: options.dryRun,
      network: options.network,
    })
  }

  if (options.sync && plan.toKeep.length > 0) {
    for (const item of plan.toKeep) {
      await syncGcpProbe(item.existing, item.probe, {
        project,
        primaryUrl: url,
        ingestToken: token,
        dryRun: options.dryRun,
      })
    }
  }

  const primaryRegion = process.env.WORKER_REGION || 'us-east'
  console.log('')
  console.log(`Primary MONITOR_REGIONS should include: ${recommendedMonitorRegions(primaryRegion, probes)}`)
  console.log('Verify live votes with: ./buddy deploy:probes --status')
}

async function reconcileHetznerFleet(hetznerProbes: Probe[], options: DeployProbesOptions): Promise<void> {
  const declared = new Map(hetznerProbes.map(p => [p.region, p]))
  const running = await runningHetznerProbes()
  const runningRegions = new Set(running.map(s => s.labels.region).filter(Boolean))

  const toDestroy = running.filter(s => !declared.has(s.labels.region))
  const toProvision = hetznerProbes.filter(p => !runningRegions.has(p.region))

  console.log(`Hetzner probe fleet: ${declared.size} declared, ${running.length} running.`)
  if (toDestroy.length === 0 && toProvision.length === 0) {
    console.log('✓ Hetzner probe fleet already matches config.')
    return
  }

  for (const s of toDestroy)
    console.log(`  -> decommission ${s.name} (region ${s.labels.region || '?'})`)
  for (const p of toProvision)
    console.log(`  -> provision ${p.region} (${p.location})`)

  if (toDestroy.length > 0 && !options.yes && !options.dryRun) {
    console.error(`✗ Refusing to decommission ${toDestroy.length} Hetzner probe box(es) without --yes. Re-run with --yes.`)
    process.exit(ExitCode.FatalError)
  }

  for (const s of toDestroy)
    await destroyHetznerProbe(s, options.dryRun)
  for (const p of toProvision)
    await provisionHetznerProbe(p, options.dryRun)
}

export default function (cli: CLI) {
  cli
    .command('deploy:probes', 'Reconcile the multi-region probe fleet (GCP / Hetzner) to config/probes.ts')
    .option('--dry-run', 'Show the plan without provisioning or destroying anything', { default: false })
    .option('--yes', 'Apply without the interactive confirmation prompt', { default: false })
    .option('--gcp-project <id>', 'GCP project ID (defaults to GCP_PROJECT_ID or active gcloud config)')
    .option('--network <name>', 'GCP VPC network name (default: default)')
    .option('--sync', 'Push updated scripts/region-probe.ts and systemd units to existing GCP probe VMs', { default: false })
    .option('--status', 'Query primary /api/regions/<token>/status to verify live multi-region voting', { default: false })
    .action(async (options: DeployProbesOptions) => {
      try {
        if (options.status) {
          const token = ingestToken()
          if (!token) {
            console.error('✗ REGIONAL_INGEST_TOKEN is required for --status.')
            process.exit(ExitCode.FatalError)
          }
          const summary = await fetchRegionFleetStatus(primaryUrl(), token)
          console.log(`Configured regions: ${summary.configured_regions.join(', ')} (min confirm: ${summary.min_regions_to_confirm}, freshness: ${summary.freshness_seconds}s)`)
          for (const m of summary.monitors) {
            const votes = m.regions.map(r => `${r.region}=${r.status}${r.configured ? '' : ' (unconfigured)'}`).join(', ')
            console.log(`  #${m.id} ${m.name} [${m.type}] -> consensus=${m.consensus} (stored=${m.stored_status}) | ${votes || 'no fresh votes'}`)
          }
          process.exit(ExitCode.Success)
        }

        const gcpProbes = probes.filter(p => (p.provider ?? 'gcp') === 'gcp')
        const hetznerProbes = probes.filter(p => p.provider === 'hetzner')

        if (gcpProbes.length > 0 || options.gcpProject)
          await reconcileGcpFleet(gcpProbes, options)

        if (hetznerProbes.length > 0 || (process.env.HCLOUD_TOKEN && gcpProbes.length === 0))
          await reconcileHetznerFleet(hetznerProbes, options)

        console.log(options.dryRun ? '✓ Dry-run complete.' : '✓ Probe fleet reconciled.')
        process.exit(ExitCode.Success)
      }
      catch (error) {
        console.error(`✗ deploy:probes failed: ${error instanceof Error ? error.message : String(error)}`)
        process.exit(ExitCode.FatalError)
      }
    })
}

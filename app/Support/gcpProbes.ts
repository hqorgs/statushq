import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import type { Probe } from '../../config/probes'

export const GCP_PROBE_LABEL_APP = 'statushq'
export const GCP_PROBE_LABEL_ROLE = 'probe'
export const GCP_PROBE_NETWORK_TAG = 'statushq-probe'
export const GCP_DEFAULT_MACHINE_TYPE = 'e2-micro'
export const GCP_DEFAULT_DISK_SIZE_GB = 10
export const GCP_IMAGE_FAMILY = 'debian-12'
export const GCP_IMAGE_PROJECT = 'debian-cloud'
export const GCP_IAP_CIDR = '35.235.240.0/20'

export interface RunningGcpProbe {
  name: string
  zone: string
  machineType: string
  status: string
  region: string
  externalIp: string | null
  labels: Record<string, string>
}

export interface GcpReconcilePlan {
  toProvision: Probe[]
  toDestroy: RunningGcpProbe[]
  toRecreate: Array<{ probe: Probe, existing: RunningGcpProbe, reason: string }>
  toKeep: Array<{ probe: Probe, existing: RunningGcpProbe }>
}

export interface GcpExecResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type GcpRunner = (args: string[]) => Promise<GcpExecResult>

/**
 * Convert a logical region tag (e.g. `eu-central`) into a valid GCP label/name
 * segment (lowercase alphanumeric + hyphens).
 */
export function sanitizeGcpSegment(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!cleaned)
    throw new Error(`Invalid probe region name: ${JSON.stringify(raw)}`)
  return cleaned
}

/** Deterministic RFC1035 instance name for a probe region. */
export function gcpInstanceName(region: string): string {
  const seg = sanitizeGcpSegment(region)
  return `statushq-probe-${seg}`.slice(0, 63).replace(/-+$/, '')
}

/** Extract the short zone or machine type name from a GCP resource self-link. */
export function gcpShortResource(urlOrName: string | undefined | null): string {
  if (!urlOrName)
    return ''
  const parts = String(urlOrName).split('/')
  return parts[parts.length - 1] || ''
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

/**
 * Generate an idempotent Debian 12 startup script that installs Bun, writes
 * the self-contained `scripts/region-probe.ts`, locks down `/etc/statushq/region-probe.env`
 * (`chmod 0600`), installs the hardened systemd service + 60s timer, and runs
 * the first probe cycle immediately.
 */
export function buildGcpStartupScript(params: {
  primaryUrl: string
  ingestToken: string
  region: string
  probeScriptSource: string
  serviceUnitSource: string
  timerUnitSource: string
}): string {
  const primaryUrl = params.primaryUrl.trim().replace(/\/+$/, '')
  const ingestToken = params.ingestToken.trim()
  const region = sanitizeGcpSegment(params.region)

  if (!primaryUrl || !/^https?:\/\//i.test(primaryUrl))
    throw new Error('PRIMARY_URL must be an http(s):// URL')
  if (!ingestToken)
    throw new Error('REGIONAL_INGEST_TOKEN is required to configure a GCP probe')

  const scriptB64 = Buffer.from(params.probeScriptSource, 'utf8').toString('base64')
  const serviceB64 = Buffer.from(params.serviceUnitSource, 'utf8').toString('base64')
  const timerB64 = Buffer.from(params.timerUnitSource, 'utf8').toString('base64')

  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'export HOME="${HOME:-/root}"',
    'export PATH="/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"',
    'export DEBIAN_FRONTEND=noninteractive',
    '',
    '# 1. Base runtime packages + automatic security updates',
    'if ! command -v curl >/dev/null 2>&1 || ! command -v unzip >/dev/null 2>&1 || ! command -v ping >/dev/null 2>&1; then',
    '  apt-get update -qq',
    '  apt-get install -y -qq curl unzip ca-certificates iputils-ping unattended-upgrades >/dev/null',
    'fi',
    '',
    '# 2. Install Bun globally for DynamicUser systemd service',
    'if [ ! -x /usr/local/bin/bun ]; then',
    '  if [ -x /root/.bun/bin/bun ]; then',
    '    install -m 0755 /root/.bun/bin/bun /usr/local/bin/bun',
    '  else',
    '    curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash',
    '    chmod 0755 /usr/local/bin/bun',
    '  fi',
    'fi',
    '',
    '# 3. Install self-contained regional probe script + env + systemd units',
    'install -d -m 0755 /opt/statushq/scripts',
    'install -d -m 0700 /etc/statushq',
    '',
    `cat <<'EOF' | base64 -d > /opt/statushq/scripts/region-probe.ts`,
    scriptB64,
    'EOF',
    'chmod 0644 /opt/statushq/scripts/region-probe.ts',
    '',
    'umask 077',
    'cat > /etc/statushq/region-probe.env <<EOF',
    `PRIMARY_URL=${primaryUrl}`,
    `REGIONAL_INGEST_TOKEN=${ingestToken}`,
    `WORKER_REGION=${region}`,
    'EOF',
    'chmod 0600 /etc/statushq/region-probe.env',
    'umask 022',
    '',
    `cat <<'EOF' | base64 -d > /etc/systemd/system/region-probe.service`,
    serviceB64,
    'EOF',
    'chmod 0644 /etc/systemd/system/region-probe.service',
    '',
    `cat <<'EOF' | base64 -d > /etc/systemd/system/region-probe.timer`,
    timerB64,
    'EOF',
    'chmod 0644 /etc/systemd/system/region-probe.timer',
    '',
    '# 4. Enable 60s timer and kick off initial probe',
    'systemctl daemon-reload',
    'systemctl enable --now region-probe.timer',
    'systemctl start --no-block region-probe.service || true',
    `echo ${shellSingleQuote(`[statushq-probe] configured region=${region}`)}`,
    '',
  ].join('\n')
}

/** Build `gcloud compute instances create` CLI arguments for a single probe VM. */
export function buildGcpCreateArgs(
  probe: Probe,
  options: { project: string, startupScriptPath: string, network?: string },
): string[] {
  const region = sanitizeGcpSegment(probe.region)
  const name = gcpInstanceName(region)
  const machineType = probe.machineType || GCP_DEFAULT_MACHINE_TYPE
  const diskSizeGb = probe.diskSizeGb ?? GCP_DEFAULT_DISK_SIZE_GB
  const args = [
    'compute',
    'instances',
    'create',
    name,
    `--project=${options.project}`,
    `--zone=${probe.location}`,
    `--machine-type=${machineType}`,
    `--image-family=${GCP_IMAGE_FAMILY}`,
    `--image-project=${GCP_IMAGE_PROJECT}`,
    `--boot-disk-size=${diskSizeGb}GB`,
    '--boot-disk-type=pd-standard',
    `--labels=app=${GCP_PROBE_LABEL_APP},role=${GCP_PROBE_LABEL_ROLE},region=${region}`,
    `--tags=${GCP_PROBE_NETWORK_TAG}`,
    // Push probes only need outbound internet access; attach NO GCP IAM identity.
    '--no-service-account',
    '--no-scopes',
    '--shielded-secure-boot',
    '--shielded-vtpm',
    '--shielded-integrity-monitoring',
    '--metadata=enable-oslogin=TRUE',
    `--metadata-from-file=startup-script=${options.startupScriptPath}`,
    '--quiet',
  ]
  if (options.network)
    args.push(`--network=${options.network}`)
  return args
}

/**
 * Firewall rules for `statushq-probe` tagged VMs:
 * - Deny all public ingress by default (priority 1000)
 * - Allow SSH exclusively via GCP Identity-Aware Proxy (35.235.240.0/20, priority 900)
 */
export function buildGcpFirewallRuleSpecs(project: string, network = 'default'): Array<{ name: string, args: string[] }> {
  return [
    {
      name: 'statushq-probe-deny-ingress',
      args: [
        'compute',
        'firewall-rules',
        'create',
        'statushq-probe-deny-ingress',
        `--project=${project}`,
        `--network=${network}`,
        '--direction=INGRESS',
        '--priority=1000',
        '--action=DENY',
        '--rules=all',
        '--source-ranges=0.0.0.0/0',
        `--target-tags=${GCP_PROBE_NETWORK_TAG}`,
        '--description=Block all direct public ingress to StatusHQ regional probe VMs',
        '--quiet',
      ],
    },
    {
      name: 'statushq-probe-allow-iap-ssh',
      args: [
        'compute',
        'firewall-rules',
        'create',
        'statushq-probe-allow-iap-ssh',
        `--project=${project}`,
        `--network=${network}`,
        '--direction=INGRESS',
        '--priority=900',
        '--action=ALLOW',
        '--rules=tcp:22',
        `--source-ranges=${GCP_IAP_CIDR}`,
        `--target-tags=${GCP_PROBE_NETWORK_TAG}`,
        '--description=Allow SSH to StatusHQ regional probe VMs exclusively via GCP IAP',
        '--quiet',
      ],
    },
  ]
}

/** Parse raw `gcloud compute instances list --format=json` output. */
export function parseGcpInstancesJson(rawJson: string): RunningGcpProbe[] {
  const parsed = JSON.parse(rawJson || '[]') as Array<Record<string, any>>
  if (!Array.isArray(parsed))
    return []

  return parsed.map((item) => {
    const labels = (item.labels && typeof item.labels === 'object' ? item.labels : {}) as Record<string, string>
    const nics = Array.isArray(item.networkInterfaces) ? item.networkInterfaces : []
    const accessConfigs = Array.isArray(nics[0]?.accessConfigs) ? nics[0].accessConfigs : []
    const externalIp = typeof accessConfigs[0]?.natIP === 'string' ? accessConfigs[0].natIP : null

    return {
      name: String(item.name || ''),
      zone: gcpShortResource(item.zone),
      machineType: gcpShortResource(item.machineType),
      status: String(item.status || ''),
      region: String(labels.region || ''),
      externalIp,
      labels,
    }
  })
}

/** Pure diff between declared GCP probes and running GCP Compute Engine VMs. */
export function planGcpReconciliation(declared: Probe[], running: RunningGcpProbe[]): GcpReconcilePlan {
  const gcpDeclared = declared.filter(p => (p.provider ?? 'gcp') === 'gcp')
  const declaredByRegion = new Map(gcpDeclared.map(p => [sanitizeGcpSegment(p.region), p]))
  const runningByRegion = new Map<string, RunningGcpProbe>()
  const toDestroy: RunningGcpProbe[] = []

  for (const vm of running) {
    const region = vm.region ? sanitizeGcpSegment(vm.region) : ''
    if (!region || !declaredByRegion.has(region) || runningByRegion.has(region)) {
      toDestroy.push(vm)
      continue
    }
    runningByRegion.set(region, vm)
  }

  const toProvision: Probe[] = []
  const toRecreate: Array<{ probe: Probe, existing: RunningGcpProbe, reason: string }> = []
  const toKeep: Array<{ probe: Probe, existing: RunningGcpProbe }> = []

  for (const [region, probe] of declaredByRegion.entries()) {
    const existing = runningByRegion.get(region)
    if (!existing) {
      toProvision.push(probe)
      continue
    }
    const desiredMachine = probe.machineType || GCP_DEFAULT_MACHINE_TYPE
    if (existing.zone !== probe.location) {
      toRecreate.push({ probe, existing, reason: `zone changed (${existing.zone} -> ${probe.location})` })
    }
    else if (existing.machineType && existing.machineType !== desiredMachine) {
      toRecreate.push({ probe, existing, reason: `machineType changed (${existing.machineType} -> ${desiredMachine})` })
    }
    else {
      toKeep.push({ probe, existing })
    }
  }

  return { toProvision, toDestroy, toRecreate, toKeep }
}

/** Default `gcloud` subprocess runner using Bun.spawn (no shell interpolation). */
export async function runGcloud(args: string[]): Promise<GcpExecResult> {
  const proc = Bun.spawn(['gcloud', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: process.env,
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { exitCode, stdout, stderr }
}

export async function ensureGcloudReady(runner: GcpRunner = runGcloud): Promise<{ version: string, account: string }> {
  let versionRes: GcpExecResult
  try {
    versionRes = await runner(['--version'])
  }
  catch {
    throw new Error('gcloud CLI is not installed. Install it via Pantry: pantry install -g gcloud && gcloud auth login')
  }
  if (versionRes.exitCode !== 0)
    throw new Error('gcloud CLI is not available. Install it via Pantry: pantry install -g gcloud && gcloud auth login')

  const authRes = await runner(['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'])
  const account = authRes.stdout.trim().split('\n')[0]?.trim() || ''
  if (authRes.exitCode !== 0 || !account)
    throw new Error('No active gcloud account. Run `gcloud auth login` (or set GOOGLE_APPLICATION_CREDENTIALS in CI).')

  const versionLine = versionRes.stdout.trim().split('\n')[0] || 'gcloud'
  return { version: versionLine, account }
}

export async function resolveGcpProject(explicitProject?: string, runner: GcpRunner = runGcloud): Promise<string> {
  const fromEnv = explicitProject || process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || process.env.CLOUDSDK_CORE_PROJECT
  if (fromEnv && fromEnv.trim())
    return fromEnv.trim()

  const res = await runner(['config', 'get-value', 'project'])
  const configured = res.stdout.trim()
  if (res.exitCode === 0 && configured && configured !== '(unset)')
    return configured

  throw new Error('GCP project ID is not set. Pass --gcp-project <id>, set GCP_PROJECT_ID, or run `gcloud config set project <id>`.')
}

export async function listGcpProbes(project: string, runner: GcpRunner = runGcloud): Promise<RunningGcpProbe[]> {
  const res = await runner([
    'compute',
    'instances',
    'list',
    `--project=${project}`,
    `--filter=labels.app=${GCP_PROBE_LABEL_APP} AND labels.role=${GCP_PROBE_LABEL_ROLE}`,
    '--format=json',
  ])
  if (res.exitCode !== 0)
    throw new Error(`gcloud compute instances list failed: ${res.stderr.trim() || res.stdout.trim()}`)
  return parseGcpInstancesJson(res.stdout)
}

export async function ensureGcpProbeFirewalls(
  project: string,
  options: { dryRun?: boolean, network?: string, runner?: GcpRunner } = {},
): Promise<void> {
  const runner = options.runner ?? runGcloud
  const network = options.network ?? 'default'
  const specs = buildGcpFirewallRuleSpecs(project, network)

  const existingRes = await runner([
    'compute',
    'firewall-rules',
    'list',
    `--project=${project}`,
    '--format=value(name)',
  ])
  const existing = new Set(
    existingRes.exitCode === 0
      ? existingRes.stdout.split('\n').map(s => s.trim()).filter(Boolean)
      : [],
  )

  for (const spec of specs) {
    if (existing.has(spec.name))
      continue
    if (options.dryRun) {
      console.log(`  [dry-run] would create GCP firewall rule ${spec.name}`)
      continue
    }
    const created = await runner(spec.args)
    if (created.exitCode !== 0 && !/already exists/i.test(created.stderr))
      throw new Error(`Failed creating firewall rule ${spec.name}: ${created.stderr.trim() || created.stdout.trim()}`)
    console.log(`  ✓ Ensured firewall rule ${spec.name}`)
  }
}

export function loadProbeBundleSources(rootDir = process.cwd()): {
  probeScriptSource: string
  serviceUnitSource: string
  timerUnitSource: string
} {
  return {
    probeScriptSource: readFileSync(resolve(rootDir, 'scripts/region-probe.ts'), 'utf8'),
    serviceUnitSource: readFileSync(resolve(rootDir, 'scripts/deploy/region-probe.service'), 'utf8'),
    timerUnitSource: readFileSync(resolve(rootDir, 'scripts/deploy/region-probe.timer'), 'utf8'),
  }
}

export async function provisionGcpProbe(
  probe: Probe,
  options: {
    project: string
    primaryUrl: string
    ingestToken: string
    dryRun?: boolean
    network?: string
    rootDir?: string
    runner?: GcpRunner
  },
): Promise<void> {
  const runner = options.runner ?? runGcloud
  const name = gcpInstanceName(probe.region)
  const machine = probe.machineType || GCP_DEFAULT_MACHINE_TYPE

  if (options.dryRun) {
    console.log(`  [dry-run] would PROVISION GCP VM ${name} (${probe.location}, ${machine}, ${probe.diskSizeGb ?? GCP_DEFAULT_DISK_SIZE_GB}GB, no-service-account)`)
    return
  }

  const sources = loadProbeBundleSources(options.rootDir)
  const startupScript = buildGcpStartupScript({
    primaryUrl: options.primaryUrl,
    ingestToken: options.ingestToken,
    region: probe.region,
    ...sources,
  })

  const tempDir = mkdtempSync(join(tmpdir(), 'statushq-gcp-probe-'))
  const scriptPath = join(tempDir, `${name}-startup.sh`)
  try {
    writeFileSync(scriptPath, startupScript, { mode: 0o600 })
    console.log(`  Provisioning GCP probe ${name} in ${probe.location} (${machine})...`)
    const args = buildGcpCreateArgs(probe, {
      project: options.project,
      startupScriptPath: scriptPath,
      network: options.network,
    })
    const res = await runner(args)
    if (res.exitCode !== 0)
      throw new Error(`gcloud create failed for ${name}: ${res.stderr.trim() || res.stdout.trim()}`)
    console.log(`  ✓ Provisioned ${name} (${probe.location})`)
  }
  finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

export async function destroyGcpProbe(
  instance: RunningGcpProbe,
  options: { project: string, dryRun?: boolean, runner?: GcpRunner },
): Promise<void> {
  const runner = options.runner ?? runGcloud
  if (options.dryRun) {
    console.log(`  [dry-run] would DECOMMISSION GCP VM ${instance.name} (${instance.zone}, ${instance.externalIp || 'no-ip'})`)
    return
  }
  console.log(`  Decommissioning GCP probe ${instance.name} (${instance.zone})...`)
  const res = await runner([
    'compute',
    'instances',
    'delete',
    instance.name,
    `--project=${options.project}`,
    `--zone=${instance.zone}`,
    '--quiet',
  ])
  if (res.exitCode !== 0)
    throw new Error(`gcloud delete failed for ${instance.name}: ${res.stderr.trim() || res.stdout.trim()}`)
  console.log(`  ✓ Destroyed ${instance.name}`)
}

export async function syncGcpProbe(
  instance: RunningGcpProbe,
  probe: Probe,
  options: {
    project: string
    primaryUrl: string
    ingestToken: string
    dryRun?: boolean
    rootDir?: string
    runner?: GcpRunner
  },
): Promise<void> {
  const runner = options.runner ?? runGcloud
  if (options.dryRun) {
    console.log(`  [dry-run] would SYNC scripts/region-probe.ts + units to ${instance.name} (${instance.zone}) via IAP SSH`)
    return
  }

  const sources = loadProbeBundleSources(options.rootDir)
  const startupScript = buildGcpStartupScript({
    primaryUrl: options.primaryUrl,
    ingestToken: options.ingestToken,
    region: probe.region,
    ...sources,
  })
  const encoded = Buffer.from(startupScript, 'utf8').toString('base64')
  const remoteCmd = `echo ${shellSingleQuote(encoded)} | base64 -d | sudo bash`

  console.log(`  Syncing probe bundle to ${instance.name} (${instance.zone}) via IAP SSH...`)
  const res = await runner([
    'compute',
    'ssh',
    instance.name,
    `--project=${options.project}`,
    `--zone=${instance.zone}`,
    '--tunnel-through-iap',
    '--command',
    remoteCmd,
    '--quiet',
  ])
  if (res.exitCode !== 0)
    throw new Error(`gcloud ssh sync failed for ${instance.name}: ${res.stderr.trim() || res.stdout.trim()}`)
  console.log(`  ✓ Synced ${instance.name}`)
}

export interface FleetStatusSummary {
  configured_regions: string[]
  min_regions_to_confirm: number
  freshness_seconds: number
  monitors: Array<{
    id: number
    name: string
    type: string
    stored_status: string
    consensus: string
    regions: Array<{ region: string, status: string, checked_at: string, configured: boolean }>
  }>
}

export async function fetchRegionFleetStatus(primaryUrl: string, ingestToken: string): Promise<FleetStatusSummary> {
  const url = `${primaryUrl.replace(/\/+$/, '')}/api/regions/${encodeURIComponent(ingestToken)}/status`
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`GET /api/regions/<token>/status failed (${res.status}): ${body}`)
  }
  return (await res.json()) as FleetStatusSummary
}

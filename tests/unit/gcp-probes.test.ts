import { describe, expect, test } from 'bun:test'
import { probes, recommendedMonitorRegions, type Probe } from '../../config/probes'
import {
  buildGcpCreateArgs,
  buildGcpFirewallRuleSpecs,
  buildGcpStartupScript,
  GCP_DEFAULT_MACHINE_TYPE,
  GCP_IAP_CIDR,
  GCP_PROBE_NETWORK_TAG,
  gcpInstanceName,
  gcpShortResource,
  loadProbeBundleSources,
  parseGcpInstancesJson,
  planGcpReconciliation,
  sanitizeGcpSegment,
} from '../../app/Support/gcpProbes'

describe('config/probes.ts global GCP fleet', () => {
  test('declares at least two global e2-micro GCP nodes across distinct continents', () => {
    const gcp = probes.filter(p => (p.provider ?? 'gcp') === 'gcp')
    expect(gcp.length).toBeGreaterThanOrEqual(2)
    for (const p of gcp) {
      expect(p.machineType || GCP_DEFAULT_MACHINE_TYPE).toBe('e2-micro')
      expect(p.location).toMatch(/^[a-z]+-[a-z0-9]+-[a-z]$/)
    }
    const continents = new Set(gcp.map(p => p.location.split('-')[0]))
    expect(continents.size).toBeGreaterThanOrEqual(2)
  })

  test('computes deduplicated MONITOR_REGIONS CSV including primary + fleet', () => {
    expect(recommendedMonitorRegions('us-east')).toBe('us-east,eu-central,ap-southeast')
    expect(recommendedMonitorRegions('eu-central')).toBe('eu-central,ap-southeast')
  })
})

describe('app/Support/gcpProbes.ts', () => {
  test('sanitizes region tags into valid RFC1035 GCP instance names', () => {
    expect(sanitizeGcpSegment('EU_Central')).toBe('eu-central')
    expect(gcpInstanceName('ap-southeast')).toBe('statushq-probe-ap-southeast')
    expect(gcpShortResource('https://www.googleapis.com/compute/v1/projects/p/zones/europe-west3-a')).toBe('europe-west3-a')
  })

  test('buildGcpCreateArgs configures hardened e2-micro VMs with no service account and proper labels', () => {
    const probe: Probe = {
      region: 'eu-central',
      provider: 'gcp',
      location: 'europe-west3-a',
      machineType: 'e2-micro',
      diskSizeGb: 10,
    }
    const args = buildGcpCreateArgs(probe, {
      project: 'my-statushq-gcp',
      startupScriptPath: '/tmp/startup.sh',
    })
    expect(args).toContain('statushq-probe-eu-central')
    expect(args).toContain('--project=my-statushq-gcp')
    expect(args).toContain('--zone=europe-west3-a')
    expect(args).toContain('--machine-type=e2-micro')
    expect(args).toContain('--boot-disk-size=10GB')
    expect(args).toContain('--labels=app=statushq,role=probe,region=eu-central')
    expect(args).toContain(`--tags=${GCP_PROBE_NETWORK_TAG}`)
    expect(args).toContain('--no-service-account')
    expect(args).toContain('--no-scopes')
    expect(args).toContain('--shielded-secure-boot')
    expect(args).toContain('--metadata-from-file=startup-script=/tmp/startup.sh')
  })

  test('buildGcpFirewallRuleSpecs denies public ingress and restricts SSH to GCP IAP range', () => {
    const specs = buildGcpFirewallRuleSpecs('my-proj')
    expect(specs.map(s => s.name)).toEqual([
      'statushq-probe-deny-ingress',
      'statushq-probe-allow-iap-ssh',
    ])
    expect(specs[0]!.args).toContain('--action=DENY')
    expect(specs[0]!.args).toContain('--source-ranges=0.0.0.0/0')
    expect(specs[1]!.args).toContain('--action=ALLOW')
    expect(specs[1]!.args).toContain(`--source-ranges=${GCP_IAP_CIDR}`)
    expect(specs[1]!.args).toContain('--rules=tcp:22')
  })

  test('buildGcpStartupScript embeds base64 probe sources, 0600 env file, and enables systemd timer', () => {
    const sources = loadProbeBundleSources()
    const script = buildGcpStartupScript({
      primaryUrl: 'https://statushq.org/',
      ingestToken: 'tok_abc123',
      region: 'eu-central',
      ...sources,
    })
    expect(script).toContain('#!/usr/bin/env bash')
    expect(script).toContain('export HOME="${HOME:-/root}"')
    expect(script).toContain('PRIMARY_URL=https://statushq.org')
    expect(script).toContain('REGIONAL_INGEST_TOKEN=tok_abc123')
    expect(script).toContain('WORKER_REGION=eu-central')
    expect(script).toContain('chmod 0600 /etc/statushq/region-probe.env')
    expect(script).toContain('systemctl enable --now region-probe.timer')
    expect(script).toContain('BUN_INSTALL=/usr/local bash')
  })

  test('parses gcloud compute instances JSON and reconciles provision, keep, recreate, and decommission', () => {
    const raw = JSON.stringify([
      {
        name: 'statushq-probe-eu-central',
        zone: 'https://www.googleapis.com/compute/v1/projects/p/zones/europe-west3-a',
        machineType: 'https://www.googleapis.com/compute/v1/projects/p/zones/europe-west3-a/machineTypes/e2-micro',
        status: 'RUNNING',
        labels: { app: 'statushq', role: 'probe', region: 'eu-central' },
        networkInterfaces: [{ accessConfigs: [{ natIP: '34.159.1.10' }] }],
      },
      {
        name: 'statushq-probe-us-west',
        zone: 'https://www.googleapis.com/compute/v1/projects/p/zones/us-west1-b',
        machineType: 'https://www.googleapis.com/compute/v1/projects/p/zones/us-west1-b/machineTypes/e2-small',
        status: 'RUNNING',
        labels: { app: 'statushq', role: 'probe', region: 'us-west' },
        networkInterfaces: [{ accessConfigs: [{ natIP: '35.247.1.20' }] }],
      },
      {
        name: 'statushq-probe-old-region',
        zone: 'https://www.googleapis.com/compute/v1/projects/p/zones/southamerica-east1-a',
        machineType: 'https://www.googleapis.com/compute/v1/projects/p/zones/southamerica-east1-a/machineTypes/e2-micro',
        status: 'RUNNING',
        labels: { app: 'statushq', role: 'probe', region: 'sa-east' },
        networkInterfaces: [],
      },
    ])

    const running = parseGcpInstancesJson(raw)
    expect(running).toHaveLength(3)
    expect(running[0]!.externalIp).toBe('34.159.1.10')

    const declared: Probe[] = [
      { region: 'eu-central', provider: 'gcp', location: 'europe-west3-a', machineType: 'e2-micro' },
      { region: 'us-west', provider: 'gcp', location: 'us-west1-b', machineType: 'e2-micro' }, // shrunk from e2-small -> recreate
      { region: 'ap-southeast', provider: 'gcp', location: 'asia-southeast1-b', machineType: 'e2-micro' }, // new -> provision
    ]

    const plan = planGcpReconciliation(declared, running)
    expect(plan.toKeep.map(x => x.probe.region)).toEqual(['eu-central'])
    expect(plan.toRecreate.map(x => x.probe.region)).toEqual(['us-west'])
    expect(plan.toRecreate[0]!.reason).toContain('machineType changed')
    expect(plan.toProvision.map(p => p.region)).toEqual(['ap-southeast'])
    expect(plan.toDestroy.map(v => v.region)).toEqual(['sa-east'])
  })
})

describe('probe workflow', () => {
  test('checks credentials for the declared providers before authenticating', async () => {
    const workflow = Bun.YAML.parse(await Bun.file('.github/workflows/probes.yml').text()) as {
      on: { push: { paths: string[] }, workflow_dispatch: { inputs: { dryRun: { default: boolean } } } }
      jobs: { reconcile: { steps: { id?: string, if?: string, run?: string }[] } }
    }
    const steps = workflow.jobs.reconcile.steps
    for (const step of steps)
      expect(step.if ?? '').not.toContain('secrets.')
    expect(workflow.on.push.paths).not.toContain('.github/workflows/probes.yml')
    expect(workflow.on.workflow_dispatch.inputs.dryRun.default).toBe(true)
    const check = steps.find(step => step.id === 'providers')!.run!.replaceAll(' >> "$GITHUB_OUTPUT"', '')
    function plan(env: Record<string, string>) {
      const result = Bun.spawnSync(['bash', '-e', '-c', check], {
        env: { PATH: process.env.PATH, ...env },
      })
      expect(result.exitCode).toBe(0)
      return result.stdout.toString()
    }
    expect(plan({ HAS_HETZNER: 'true' })).toContain('::warning::')
    expect(plan({ HAS_PROJECT: 'true' })).not.toContain('ready=true')
    expect(plan({ HAS_KEY: 'true' })).not.toContain('ready=true')
    expect(plan({ HAS_PROJECT: 'true', HAS_KEY: 'true', HAS_WIF: 'true' })).toBe('auth=key\nready=true\n')
    expect(plan({ HAS_PROJECT: 'true', HAS_WIF: 'true' })).toBe('auth=wif\nready=true\n')
  })
})

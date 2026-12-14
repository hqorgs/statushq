/**
 * **Probe fleet** - the declarative source of truth for secondary-region
 * check probes that feed multi-region consensus (see config/regions.ts).
 *
 * Each GCP probe is a tiny `e2-micro` Compute Engine VM running the
 * self-contained push probe (`scripts/region-probe.ts`) on a 60s systemd
 * timer with zero open inbound ports and no attached GCP service account.
 *
 * This list is RECONCILED by `buddy deploy:probes` (and `.github/workflows/probes.yml`):
 *   - a probe listed here with no running VM is PROVISIONED;
 *   - a probe VM labelled `app=statushq,role=probe` that is NO LONGER listed
 *     here is DECOMMISSIONED (destroyed, stopping billing immediately).
 *
 * Adding or removing a global region is editing this file and running
 * `./buddy deploy:probes --yes` (then updating `MONITOR_REGIONS` on the primary).
 */
export type ProbeProvider = 'gcp' | 'hetzner'

export interface Probe {
  /** Logical region tag - becomes WORKER_REGION and the VM's `region` label. */
  region: string
  /** Cloud provider hosting this probe box. Defaults to `'gcp'`. */
  provider?: ProbeProvider
  /**
   * Datacenter zone or location:
   * - GCP: Compute Engine zone (e.g. `europe-west3-a`, `asia-southeast1-b`)
   * - Hetzner: location code (e.g. `ash`, `nbg1`)
   */
  location: string
  /** GCP Compute Engine machine type (default: `'e2-micro'`). */
  machineType?: string
  /** GCP boot disk size in GB (default: `10`). */
  diskSizeGb?: number
  /** Hetzner provider-agnostic size (default: `'micro'`). */
  size?: 'nano' | 'micro' | 'small'
  /** Optional human-readable location label for CLI output. */
  description?: string
}

/**
 * Primary server runs in Ashburn, VA (`us-east`). Adding Frankfurt (`eu-central`)
 * and Singapore (`ap-southeast`) gives 3-continent coverage with 2-of-3 quorum
 * (`CONSENSUS_MIN_REGIONS=2`) for ~$25/mo total on GCP credits.
 */
export const probes: Probe[] = [
  {
    region: 'eu-central',
    provider: 'gcp',
    location: 'europe-west3-a',
    machineType: 'e2-micro',
    diskSizeGb: 10,
    description: 'Frankfurt, Germany (Europe)',
  },
  {
    region: 'ap-southeast',
    provider: 'gcp',
    location: 'asia-southeast1-b',
    machineType: 'e2-micro',
    diskSizeGb: 10,
    description: 'Singapore (Asia-Pacific)',
  },
  // Optional 3rd global node (GCP Always Free eligible e2-micro in Oregon):
  // {
  //   region: 'us-west',
  //   provider: 'gcp',
  //   location: 'us-west1-b',
  //   machineType: 'e2-micro',
  //   diskSizeGb: 10,
  //   description: 'Oregon, USA (US West)',
  // },
]

/** Build the expected `MONITOR_REGIONS` CSV for the primary plus declared probes. */
export function recommendedMonitorRegions(primaryRegion = 'us-east', fleet: Probe[] = probes): string {
  const seen = new Set<string>()
  const list: string[] = []
  for (const region of [primaryRegion, ...fleet.map(p => p.region)]) {
    const clean = region.trim()
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      list.push(clean)
    }
  }
  return list.join(',')
}

export default probes

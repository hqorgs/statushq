import type { ManagedStatusHost } from '../app/Support/managedStatusHosts'
import { configuredStatusHosts } from '../app/Support/managedStatusHosts'

interface DeploymentPlan {
  environment: string
  dryRun: boolean
  sites: { name: string, kind: string, domains: string[], path: string }[]
  operations: { phase: string, sites: string[], detail: string }[]
}

export function verifyStatusHost(plan: DeploymentPlan, managed: Pick<ManagedStatusHost, 'hostname' | 'site'>): void {
  const hosts = plan.sites.filter(site => site.domains.includes(managed.hostname))
  const host = hosts[0]
  if (!plan.dryRun || plan.environment !== 'production' || hosts.length !== 1 || host?.name !== managed.site || host.kind !== 'proxy' || host.path !== '/' || host.domains.length !== 1)
    throw new Error(`Expected one dedicated production proxy for ${managed.hostname}.`)
  for (const phase of ['dns', 'tls']) {
    if (!plan.operations.some(op => op.phase === phase && op.sites.includes(host.name)))
      throw new Error(`Missing ${phase} reconciliation for ${managed.hostname}.`)
  }
  if (plan.operations.some(op => op.phase === 'dns' && op.detail.toLowerCase().split(/\s+/).some((word, i, words) => word === 'mx' && words[i + 1] === managed.hostname)))
    throw new Error(`StatusHQ cannot publish MX records for ${managed.hostname}.`)
}

if (import.meta.main) {
  const prefix = 'STACKS_DEPLOY_PREVIEW_JSON='
  const line = (await Bun.stdin.text()).split('\n').find(row => row.startsWith(prefix))
  if (!line) throw new Error('Missing Buddy preview.')
  const plan = JSON.parse(line.slice(prefix.length)) as DeploymentPlan
  const configured = configuredStatusHosts()
  if (configured.length === 0) throw new Error('No managed status host is configured.')
  for (const managed of configured) {
    verifyStatusHost(plan, managed)
    console.log(`Verified dedicated ${managed.hostname} proxy, DNS and TLS plan.`)
  }
}

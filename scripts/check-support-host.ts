import { hqSupportStatusHostname } from '../app/Support/hqSupportStatusHost'

interface DeploymentPlan {
  environment: string
  dryRun: boolean
  sites: { name: string, kind: string, domains: string[], path: string }[]
  operations: { phase: string, sites: string[], detail: string }[]
}

export function verifySupportHost(plan: DeploymentPlan): void {
  const hosts = plan.sites.filter(site => site.domains.includes(hqSupportStatusHostname))
  const host = hosts[0]
  if (!plan.dryRun || plan.environment !== 'production' || hosts.length !== 1 || host?.name !== 'hqSupportStatus' || host.kind !== 'proxy' || host.path !== '/' || host.domains.length !== 1)
    throw new Error('Expected one dedicated HQ.support production proxy.')
  for (const phase of ['dns', 'tls']) {
    if (!plan.operations.some(op => op.phase === phase && op.sites.includes(host.name)))
      throw new Error(`Missing ${phase} reconciliation for the HQ.support status host.`)
  }
  if (plan.operations.some(op => op.phase === 'dns' && /\bMX\s+status\.hq\.support\b/i.test(op.detail)))
    throw new Error('StatusHQ cannot publish MX records for HQ.support.')
}

if (import.meta.main) {
  const prefix = 'STACKS_DEPLOY_PREVIEW_JSON='
  const line = (await Bun.stdin.text()).split('\n').find(row => row.startsWith(prefix))
  if (!line) throw new Error('Missing Buddy preview.')
  verifySupportHost(JSON.parse(line.slice(prefix.length)))
  console.log('Verified dedicated HQ.support proxy, DNS and TLS plan.')
}

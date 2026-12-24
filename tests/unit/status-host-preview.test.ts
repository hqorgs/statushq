import { expect, test } from 'bun:test'
import { managedStatusHosts } from '../../app/Support/managedStatusHosts'
import { verifyStatusHost } from '../../scripts/check-status-hosts'

test.each(managedStatusHosts.map(managed => [managed.hostname, managed] as const))('the deploy requires a single dedicated route with DNS and TLS for %s', (hostname, managed) => {
  const site = { name: managed.site, kind: 'proxy', domains: [hostname], path: '/' }
  const operations = ['dns', 'tls'].map(phase => ({ phase, sites: [site.name], detail: '' }))
  const plan = { dryRun: true, environment: 'production', sites: [site], operations }
  expect(() => verifyStatusHost(plan, managed)).not.toThrow()
  for (const sites of [[], [site, site], [{ ...site, domains: [...site.domains, 'statushq.org'] }]])
    expect(() => verifyStatusHost({ ...plan, sites }, managed)).toThrow('dedicated')
  for (const operation of operations)
    expect(() => verifyStatusHost({ ...plan, operations: [operation] }, managed)).toThrow('reconciliation')
  expect(() => verifyStatusHost({ ...plan, operations: [...operations, { phase: 'dns', sites: [], detail: `MX ${hostname}` }] }, managed)).toThrow('MX')
})

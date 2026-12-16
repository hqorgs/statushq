import { expect, test } from 'bun:test'
import { verifySupportHost } from '../../scripts/check-support-host'

test('the protected deploy requires a single dedicated status route with DNS and TLS', () => {
  const site = { name: 'hqSupportStatus', kind: 'proxy', domains: ['status.hq.support'], path: '/' }
  const operations = ['dns', 'tls'].map(phase => ({ phase, sites: [site.name], detail: '' }))
  const plan = { dryRun: true, environment: 'production', sites: [site], operations }
  expect(() => verifySupportHost(plan)).not.toThrow()
  for (const sites of [[], [site, site], [{ ...site, domains: [...site.domains, 'statushq.org'] }]])
    expect(() => verifySupportHost({ ...plan, sites })).toThrow('dedicated')
  for (const operation of operations)
    expect(() => verifySupportHost({ ...plan, operations: [operation] })).toThrow('reconciliation')
  expect(() => verifySupportHost({ ...plan, operations: [...operations, { phase: 'dns', sites: [], detail: 'MX status.hq.support' }] })).toThrow('MX')
})

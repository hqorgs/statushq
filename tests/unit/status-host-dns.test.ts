import { expect, test } from 'bun:test'
import { desiredDnsRecords, planDnsSync } from '@stacksjs/dns'
import { managedStatusHosts } from '../../app/Support/managedStatusHosts'
import dns from '../../config/dns'

test('Buddy plans shared mail only for the StatusHQ apex', () => {
  const plannedMx = (zone: string) => planDnsSync(desiredDnsRecords(zone, dns), [], { zone })
    .create.filter(record => record.type === 'MX')

  expect(plannedMx('statushq.org')).toEqual([
    { name: 'statushq.org', type: 'MX', content: 'mail.stacksjs.com', ttl: 600, priority: 10 },
  ])
  for (const { hostname } of managedStatusHosts)
    expect(plannedMx(hostname)).toEqual([])
})

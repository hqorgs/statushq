import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { processDirectives } from '@stacksjs/stx/process'
import { siteSlug, statusLabel, statusPillClass } from '../../app/lib/display'

const path = join(import.meta.dir, '../../resources/views/dashboard/index.stx')
const cards = readFileSync(path, 'utf8').match(/@foreach \(sites as site\)[\s\S]*?@endforeach/)?.[0]
if (!cards)
  throw new Error('Missing site cards in the overview')

test('each site links to its checks and states its health and last check in text', async () => {
  const sites = ['down', 'degraded', 'up', 'paused', 'unknown'].map((status, i) => ({
    host: `${status}.example.test`,
    slug: siteSlug(`${status}.example.test`),
    count: i + 1,
    status,
    statusLabel: statusLabel(status),
    pillClass: statusPillClass(status),
    checkedLabel: i === 4 ? '' : '2m ago',
  }))
  const html = await processDirectives(cards, { sites }, path, {}, new Set())
  const links = [...html.matchAll(/<a\s[^>]*>[\s\S]*?<\/a>/g)].map(match => match[0])
  expect(links).toHaveLength(sites.length)
  for (const [i, site] of sites.entries()) {
    const link = links[i]!
    expect(link).toContain(`href="/dashboard/sites/${site.slug}"`)
    expect(link).toContain(site.host)
    expect(link).toContain(`value="${site.status}"`)
    expect(link).toContain(site.statusLabel)
    expect(link).toContain(i === 0 ? '1 check<' : `${i + 1} checks<`)
    expect(link).toContain(site.checkedLabel ? 'Checked <time>2m ago</time>' : 'Not checked yet')
    expect(link).not.toContain('inset-y-0')
  }
})

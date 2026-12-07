import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { awaitConfig } from '@stacksjs/config'
import { db } from '@stacksjs/database'
import PruneOldCrawledPages from '../../app/Jobs/PruneOldCrawledPages'
import Crawl from '../../app/Models/Crawl'
import CrawledPage from '../../app/Models/CrawledPage'
import Monitor from '../../app/Models/Monitor'

const SEED = 90085

describe('PruneOldCrawledPages', () => {
  const DAY = 24 * 60 * 60 * 1000
  const monitorIds: number[] = []

  function ago(days: number): string {
    return new Date(Date.now() - days * DAY).toISOString()
  }

  async function makeMonitor(name: string): Promise<number> {
    const monitor = await Monitor.create({
      teamId: SEED,
      name: `${name}-${SEED}`,
      url: `https://${name}-${SEED}.example.test`,
      type: 'uptime',
    })
    const id = Number((monitor as any).id)
    monitorIds.push(id)
    return id
  }

  async function addCrawl(monitorId: number, startedAt: string, pages: string[]): Promise<number> {
    const crawl = await Crawl.create({
      monitorId,
      startedAt,
      finishedAt: startedAt,
      pagesCrawled: pages.length,
      status: 'completed',
    })
    const crawlId = Number((crawl as any).id)
    for (const url of pages) {
      await CrawledPage.create({
        crawlId,
        url,
        statusCode: 200,
        foundOnUrl: url,
        isMixedContent: false,
        isBrokenLink: false,
      })
    }
    return crawlId
  }

  async function crawlIdsFor(monitorId: number): Promise<number[]> {
    const rows = await db
      .selectFrom('crawls')
      .where('monitor_id', '=', monitorId)
      .select(['id'])
      .execute() as Array<{ id: number }>
    return rows.map(r => Number(r.id)).sort((a, b) => a - b)
  }

  async function pageCountFor(crawlId: number): Promise<number> {
    const rows = await db
      .selectFrom('crawled_pages')
      .where('crawl_id', '=', crawlId)
      .select(['id'])
      .execute()
    return rows.length
  }

  beforeAll(async () => {
    await awaitConfig()
  })

  afterAll(async () => {
    for (const monitorId of monitorIds) {
      const ids = await crawlIdsFor(monitorId)
      if (ids.length > 0) {
        await db.deleteFrom('crawled_pages').where('crawl_id', 'in', ids).execute()
        await db.deleteFrom('crawls').where('id', 'in', ids).execute()
      }
      await db.deleteFrom('monitors').where('id', '=', monitorId).execute()
    }
  })

  test('deletes crawls and crawled_pages older than 30 days while keeping recent ones', async () => {
    const monitorId = await makeMonitor('crawl-retention')
    const oldCrawl = await addCrawl(monitorId, ago(45), ['https://a.test/1', 'https://a.test/2'])
    const recentCrawl = await addCrawl(monitorId, ago(5), ['https://a.test/3'])

    await PruneOldCrawledPages.handle()

    expect(await crawlIdsFor(monitorId)).toEqual([recentCrawl])
    expect(await pageCountFor(oldCrawl)).toBe(0)
    expect(await pageCountFor(recentCrawl)).toBe(1)
  })

  test('preserves a monitor latest crawl even when it is older than 30 days', async () => {
    const monitorId = await makeMonitor('crawl-latest-kept')
    const olderCrawl = await addCrawl(monitorId, ago(90), ['https://b.test/old'])
    const latestOldCrawl = await addCrawl(monitorId, ago(40), ['https://b.test/latest'])

    await PruneOldCrawledPages.handle()

    expect(await crawlIdsFor(monitorId)).toEqual([latestOldCrawl])
    expect(await pageCountFor(olderCrawl)).toBe(0)
    expect(await pageCountFor(latestOldCrawl)).toBe(1)
  })
})

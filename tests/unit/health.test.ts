/**
 * The health endpoint statushq monitors, registered via native `route.health()`.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createStacksRouter } from '@stacksjs/router'

const ROOT = join(import.meta.dir, '../..')

describe('native route.health() for statushq', () => {
  it('registers /api/health, /api/health/live, /api/health/ready, and /health via route.health()', () => {
    const apiRoutes = readFileSync(join(ROOT, 'routes/api.ts'), 'utf8')
    expect(apiRoutes).toContain('route.health(')
    expect(apiRoutes).toContain('app: \'statushq\'')
    expect(apiRoutes).toContain('aliasPaths: [\'/health\']')
  })

  it('answers with app identity, no-store cache headers, and app-specific extra facts', async () => {
    const router = createStacksRouter()
    router.health({ app: 'statushq', extra: () => ({ migrations: { pending: 0 } }), aliasPaths: ['/health'] })

    const liveRes = await router.handleRequest(new Request('http://localhost/api/health/live'))
    expect(liveRes.status).toBe(200)
    expect(liveRes.headers.get('cache-control')).toBe('no-store')
    const liveBody = await liveRes.json() as { app?: string, status?: string }
    expect(liveBody.app).toBe('statushq')

    const aliasRes = await router.handleRequest(new Request('http://localhost/health'))
    expect([200, 503]).toContain(aliasRes.status)
    expect(aliasRes.headers.get('cache-control')).toBe('no-store')
    const aliasBody = await aliasRes.json() as { app?: string, migrations?: { pending: number } }
    expect(aliasBody.app).toBe('statushq')
    expect(aliasBody.migrations).toEqual({ pending: 0 })
  })
})

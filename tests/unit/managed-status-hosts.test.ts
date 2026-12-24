import { afterEach, beforeEach, expect, test } from 'bun:test'
import { AsyncResource } from 'node:async_hooks'
import process from 'node:process'
import { enterRequestScope, installRequestScope } from '@stacksjs/config'
import { configuredStatusHosts, managedStatusHosts, managedStatusPageId, ownsManagedStatusHost, permitsManagedStatusPage, publicStatusPageSelector } from '../../app/Support/managedStatusHosts'
import { statusPageRequestHost } from '../../app/Support/statusPageRequestHost'

const saved = Object.fromEntries(managedStatusHosts.map(managed => [managed.pageIdEnv, process.env[managed.pageIdEnv]]))

beforeEach(() => {
  for (const { pageIdEnv } of managedStatusHosts) delete process.env[pageIdEnv]
})

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

test.each(managedStatusHosts.map(managed => [managed.hostname, managed] as const))('%s shows only its own configured public page', (hostname, managed) => {
  const page = { id: 25, custom_domain: hostname, access_type: 'public' }
  expect(permitsManagedStatusPage(hostname, page)).toBe(false)
  expect(publicStatusPageSelector(hostname, managed.slug)).toBeNull()
  expect(configuredStatusHosts()).toEqual([])
  expect(ownsManagedStatusHost(hostname, 25)).toBe(false)

  process.env[managed.pageIdEnv] = '25'
  expect(configuredStatusHosts()).toEqual([{ ...managed, pageId: 25 }])
  expect(permitsManagedStatusPage(`${hostname.toUpperCase()}:443`, page)).toBe(true)
  expect(publicStatusPageSelector(hostname, managed.slug)).toEqual({ column: 'id', value: 25 })
  expect(publicStatusPageSelector(hostname, 'other')).toBeNull()
  expect(permitsManagedStatusPage(hostname, { ...page, id: 26 })).toBe(false)
  expect(permitsManagedStatusPage(hostname, { ...page, custom_domain: 'other.example' })).toBe(false)
  expect(permitsManagedStatusPage(hostname, { ...page, access_type: 'password' })).toBe(false)
  expect(ownsManagedStatusHost(hostname, 25)).toBe(true)
  expect(ownsManagedStatusHost(hostname, 26)).toBe(false)
  expect(ownsManagedStatusHost(hostname, undefined)).toBe(false)

  // Setting one page leaves the other managed hostnames closed.
  for (const other of managedStatusHosts.filter(entry => entry !== managed)) {
    expect(publicStatusPageSelector(other.hostname, other.slug)).toBeNull()
    expect(permitsManagedStatusPage(other.hostname, page)).toBe(false)
  }

  process.env[managed.pageIdEnv] = '25/other'
  expect(() => managedStatusPageId(managed)).toThrow(`${managed.pageIdEnv} must be a positive status page ID.`)
})

test('any other hostname serves every page by its slug', () => {
  expect(publicStatusPageSelector('statushq.org', 'other')).toEqual({ column: 'slug', value: 'other' })
  expect(permitsManagedStatusPage('statushq.org', { id: 26 })).toBe(true)
  expect(ownsManagedStatusHost('statushq.org', 26)).toBe(false)
})

test('reads the gateway hostname from each rendered request', () => {
  installRequestScope()
  const renderingContext = globalThis as typeof globalThis & { __stxServeContext?: { request: Request } }
  for (const hostname of ['STATUS.HQ.SUPPORT.:443', 'status.mapshq.org', 'statushq.org']) {
    new AsyncResource('statusPageRender').runInAsyncScope(() => {
      const request = new Request('http://127.0.0.1:3000/', { headers: { 'x-forwarded-host': hostname } })
      enterRequestScope(request)
      renderingContext.__stxServeContext = { request }
      expect(statusPageRequestHost('127.0.0.1:3000')).toBe(hostname.toLowerCase().replace(/\.?:443$/, ''))
    })
  }
})

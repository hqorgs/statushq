import { describe, expect, test } from 'bun:test'
import { sameOrigin } from '../../app/Hq/origin'
import { checkableOrigin } from '../../app/Hq/routeSuite'
import { escapeHtml } from '../../app/Support/html'
import { requestOrigin } from '../../app/Support/oidc'
import { assertPublicMonitorHost, assertPublicMonitorUrl, OutboundUrlError } from '../../app/Support/outbound'

describe('SSRF, origin, and escaping security guards', () => {
  test('checkableOrigin blocks IPv4-mapped IPv6, CGNAT, link-local, loopback, and metadata IPs', () => {
    for (const bad of [
      'http://169.254.169.254/',
      'http://[::ffff:169.254.169.254]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::]/',
      'http://100.64.0.1/',
      'http://[fe90::1]/',
      'http://localhost/',
      'file:///etc/passwd',
    ]) {
      expect(checkableOrigin(bad)).toBeNull()
    }
    expect(checkableOrigin('https://status.example.com/health')).toBe('https://status.example.com')
  })

  test('assertPublicMonitorUrl and assertPublicMonitorHost reject private IPs, DNS rebinding, and CLI flag injection', async () => {
    await expect(assertPublicMonitorUrl('file:///etc/passwd', { allowPrivate: false })).rejects.toThrow(OutboundUrlError)
    await expect(assertPublicMonitorUrl('http://169.254.169.254/latest/meta-data/', { allowPrivate: false })).rejects.toThrow(OutboundUrlError)
    await expect(assertPublicMonitorUrl('https://rebind.example.com/', {
      allowPrivate: false,
      resolve: async () => ['93.184.216.34', '169.254.169.254'],
    })).rejects.toThrow(OutboundUrlError)

    await expect(assertPublicMonitorHost('-f', { allowPrivate: false })).rejects.toThrow(OutboundUrlError)
    await expect(assertPublicMonitorHost('--chrome-flags=evil', { allowPrivate: true })).rejects.toThrow(OutboundUrlError)
    await expect(assertPublicMonitorHost('127.0.0.1', { allowPrivate: false })).rejects.toThrow(OutboundUrlError)
    await expect(assertPublicMonitorHost('rebind.example.com', {
      allowPrivate: false,
      resolve: async () => ['10.0.0.5'],
    })).rejects.toThrow(OutboundUrlError)

    const ok = await assertPublicMonitorHost('example.com', {
      allowPrivate: false,
      resolve: async () => ['93.184.216.34'],
    })
    expect(ok).toEqual({ host: 'example.com', addresses: ['93.184.216.34'] })
  })

  test('sameOrigin enforces protocol match and blocks cross-site Sec-Fetch-Site', () => {
    expect(sameOrigin(new Headers({ origin: 'https://statushq.org' }), 'https://statushq.org')).toBe(true)
    expect(sameOrigin(new Headers({ origin: 'http://statushq.org' }), 'https://statushq.org')).toBe(false)
    expect(sameOrigin(new Headers({ 'sec-fetch-site': 'cross-site' }), 'https://statushq.org')).toBe(false)
    expect(sameOrigin(new Headers({ referer: 'https://evil.example/attack' }), 'https://statushq.org')).toBe(false)
  })

  test('requestOrigin rejects untrusted X-Forwarded-Host in production while allowing APP_URL subdomains', () => {
    const prevEnv = process.env.APP_ENV
    const prevUrl = process.env.APP_URL
    try {
      process.env.APP_ENV = 'production'
      process.env.APP_URL = 'https://statushq.org'
      expect(requestOrigin(new Headers({ 'x-forwarded-host': 'evil.example' }))).toBe('https://statushq.org')
      expect(requestOrigin(new Headers({ host: 'staging.statushq.org' }))).toBe('https://staging.statushq.org')
    }
    finally {
      if (prevEnv === undefined) delete process.env.APP_ENV
      else process.env.APP_ENV = prevEnv
      if (prevUrl === undefined) delete process.env.APP_URL
      else process.env.APP_URL = prevUrl
    }
  })

  test('escapeHtml neutralizes HTML injection payloads', () => {
    expect(escapeHtml('<script>alert("xss")</script>')).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
  })
})

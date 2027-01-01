/**
 * The HQ email layout, provided directly by @stacksjs/defaults in stacks@0.76.27+.
 *
 * StatusHQ keeps no app-local copy of EmailLayout.stx so framework fixes land
 * automatically on every transactional and newsletter email. These tests pin
 * that we rely on the framework layout and that real renders carry the HQ
 * lockup, 30px bullet indent, dark mode chip, and site-root PNG mark.
 */
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { template } from '@stacksjs/email'

const ROOT = join(import.meta.dir, '../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
const FRAMEWORK = read('node_modules/@stacksjs/defaults/resources/components/Email/EmailLayout.stx')

describe('the framework email layout', () => {
  test('uses the framework EmailLayout with no local override copy', () => {
    expect(existsSync(join(ROOT, 'resources/components/Email/EmailLayout.stx'))).toBe(false)
    expect(FRAMEWORK).toContain('const hqMatch = /^(.+?)HQ$/.exec(brand)')
  })
})

describe('the HQ lockup', () => {
  test('the mark is a 128px PNG, since mail clients do not render SVG', () => {
    const png = readFileSync(join(ROOT, 'public/email-mark.png'))
    expect([...png.subarray(1, 4)].map(b => String.fromCharCode(b)).join('')).toBe('PNG')
    expect(png.readUInt32BE(16)).toBe(128)
    expect(png.readUInt32BE(20)).toBe(128)
  })

  test('a framework email renders the mark, the name and the HQ chip', async () => {
    const { html } = await template('password-changed', {
      variables: { appName: 'StatusHQ', appUrl: 'https://statushq.org', changedAt: 'now' },
      inline: true,
    })
    expect(html).toContain('src="https://statushq.org/email-mark.png"')
    expect(html).toMatch(/class="email-brand-name"[^>]*>Status</)
    expect(html).toMatch(/class="email-brand-chip"[^>]*>HQ</)
    expect(html).not.toContain('width:9px;height:9px;border-radius:5px')
  })

  test('the bullets sit 30px in, past the 20px the templates set inline', async () => {
    const { html } = await template('password-changed', {
      variables: { appName: 'StatusHQ', appUrl: 'https://statushq.org', changedAt: 'now' },
      inline: true,
    })
    // The inliner puts the !important rule on the element; it beats the
    // template's own `padding:0 0 0 20px` wherever it lands.
    expect(html).toMatch(/<ul\s+class="email-list"\s+style="[^"]*padding-left:30px !important/)
    expect(FRAMEWORK).toContain('\'.email-list { padding-left: 30px !important; }\',')
  })

  test('an interpolated accentBar draws the bar the framework drops', async () => {
    const { html } = await template('notification', {
      variables: { appName: 'StatusHQ', appUrl: 'https://statushq.org', level: 'error', title: 'Disk almost full', message: 'x' },
      inline: true,
    })
    expect(html).toMatch(/height:3px;[^"]*background-color:#/)
  })

  test('the app\'s own emails use the layout too, so they carry the lockup', async () => {
    for (const name of ['subscription-confirmation']) {
      const source = read(`resources/emails/${name}.stx`)
      expect({ name, layout: source.includes('<EmailLayout ') && !source.includes('<!DOCTYPE') }).toEqual({ name, layout: true })
      const { html } = await template(name, { variables: { appName: 'StatusHQ', appUrl: 'https://statushq.org' }, inline: true })
      expect({ name, chip: /class="email-brand-chip"[^>]*>HQ</.test(html) }).toEqual({ name, chip: true })
      // An attribute that opens with an interpolation is not evaluated; the
      // digest's subject once arrived in inboxes as raw braces.
      expect({ name, raw: /&#123;|\{\{/.test(html) }).toEqual({ name, raw: false })
    }
  })

  test('a bare-host app URL still gives an absolute logo and link', async () => {
    // Several apps fall back to `stacks.localhost`-style URLs with no scheme.
    const { html } = await template('password-changed', { variables: { appName: 'StatusHQ', appUrl: 'statushq.org' }, inline: true })
    expect(html).toContain('src="https://statushq.org/email-mark.png"')
    expect(html).toMatch(/href="https:\/\/statushq\.org"\s+style="text-decoration:none/)
  })

  test('a header that links deeper still loads the mark from the site root', () => {
    expect(FRAMEWORK).toContain('const siteOrigin = /^https?:\\/\\/[^/?#]+/i.exec(siteUrl)?.[0] || siteUrl')
    const origin = /^https?:\/\/[^/?#]+/i.exec('https://statushq.org/dashboard/keys?x=1')?.[0]
    expect(origin).toBe('https://statushq.org')
  })

  test('the chip turns dark with the rest of the card', () => {
    expect(FRAMEWORK).toContain('\'  .email-brand-chip { background-color: #27272a !important;')
    expect(FRAMEWORK).toContain('\'[data-ogsc] .email-brand-chip { background-color: #27272a !important;')
  })
})

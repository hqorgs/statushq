import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { paletteFor, themeOptions } from '@stacksjs/stx/native/desktop'
import {
  isThemeId,
  resolveThemeIds,
  THEME_COOKIES,
  THEME_DEFAULTS,
  themeCards,
  themeCookie,
  themeCss,
  THEMED_ROOT,
  themeHead,
  themeStyleTag,
  themeTokens,
} from '../../app/lib/webTheme'

const ROOT = join(import.meta.dir, '../..')
const VIEWS = join(ROOT, 'resources/views')

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.stx') ? [path] : []
  })
}

// Every color token config/css.ts `paletteCss()` declares and the dashboard reads.
const TOKENS = ['--bg', '--surface', '--surface-2', '--fg', '--muted', '--border', '--border-strong', '--accent', '--accent-fg', '--accent-soft', '--success', '--success-soft', '--amber', '--amber-soft', '--danger', '--danger-soft']

describe('Rex theme catalog on the web dashboard (#78)', () => {
  test('the defaults are the pair the Mac app opens with', () => {
    const native = readFileSync(join(ROOT, 'resources/native/desktop/appearance.ts'), 'utf8')
    expect(native).toContain(`const DEFAULT_LIGHT_ID = '${THEME_DEFAULTS.light}'`)
    expect(native).toContain(`const DEFAULT_DARK_ID = '${THEME_DEFAULTS.dark}'`)
    expect(isThemeId('light', THEME_DEFAULTS.light)).toBe(true)
    expect(isThemeId('dark', THEME_DEFAULTS.dark)).toBe(true)
  })

  test('a fresh browser gets the defaults, and tampered cookies fall back to them', () => {
    expect(resolveThemeIds(undefined)).toEqual({ ...THEME_DEFAULTS })
    expect(resolveThemeIds({})).toEqual({ ...THEME_DEFAULTS })
    expect(resolveThemeIds({ [THEME_COOKIES.light]: 'nope', [THEME_COOKIES.dark]: '</style><script>' })).toEqual({ ...THEME_DEFAULTS })
    // A dark id in the light cookie is not a light theme.
    expect(resolveThemeIds({ [THEME_COOKIES.light]: THEME_DEFAULTS.dark }).light).toBe(THEME_DEFAULTS.light)
    const light = themeOptions('light').map(o => o.value).find(id => id !== THEME_DEFAULTS.light)!
    expect(resolveThemeIds({ [THEME_COOKIES.light]: light }).light).toBe(light)
  })

  test('every catalog theme produces every token', () => {
    expect(themeOptions('light')).toHaveLength(14)
    expect(themeOptions('dark')).toHaveLength(27)
    for (const scheme of ['light', 'dark'] as const) {
      for (const { value } of themeOptions(scheme)) {
        const tokens = themeTokens(paletteFor(scheme, value, THEME_DEFAULTS))
        expect(tokens['color-scheme']).toBe(scheme)
        for (const token of TOKENS) {
          expect(typeof tokens[token]).toBe('string')
          expect(tokens[token].length).toBeGreaterThan(0)
        }
      }
    }
  })

  test('only the dashboard is themed, and the toggle still picks light or dark', () => {
    const css = themeCss({ ...THEME_DEFAULTS })
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].map(m => m[1].trim()).filter(s => !s.startsWith('@media'))
    expect(selectors).toEqual([THEMED_ROOT, `${THEMED_ROOT}:not([data-theme="light"])`, `${THEMED_ROOT}[data-theme="dark"]`])
    // The nav the root is keyed to is the dashboard's, and no marketing or status view renders it.
    expect(readFileSync(join(VIEWS, 'partials/app-nav.stx'), 'utf8')).toContain('class="app-nav"')
    const outside = walk(VIEWS).filter(f => !f.includes('/dashboard/') && /@include\([^)]*app-nav\.stx/.test(readFileSync(f, 'utf8')))
    expect(outside.map(f => relative(VIEWS, f))).toEqual([])
    expect(themeStyleTag(null)).toStartWith('<style data-statushq-theme>')
  })

  test('the theme-color metas follow the picked themes and replace stx\'s own', () => {
    const head = themeHead({ [THEME_COOKIES.dark]: themeOptions('dark')[3].value })
    expect(head.meta.every(m => m['data-stx-theme-meta'] === '1')).toBe(true)
    expect(head.meta.filter(m => m.name === 'theme-color').map(m => m.content)).toEqual([
      paletteFor('light', THEME_DEFAULTS.light, THEME_DEFAULTS).backgroundHex,
      paletteFor('dark', themeOptions('dark')[3].value, THEME_DEFAULTS).backgroundHex,
    ])
  })

  test('the picker lists the default first and marks the theme in force', () => {
    const cards = themeCards('dark', THEME_DEFAULTS.dark)
    expect(cards).toHaveLength(27)
    expect(cards[0]).toMatchObject({ id: THEME_DEFAULTS.dark, isDefault: true, pressed: 'true', cls: 'theme-card is-on' })
    expect(cards.filter(c => c.pressed === 'true')).toHaveLength(1)
  })

  test('the cookie is a year long, lax, and secure over https', () => {
    expect(themeCookie('light', 'orchard-breeze', true)).toBe(`${THEME_COOKIES.light}=orchard-breeze; path=/; max-age=31536000; samesite=lax; secure`)
    expect(themeCookie('dark', 'moss-cathedral', false)).not.toContain('secure')
  })

  test('every dashboard page prints the theme, its useHead before any other', () => {
    expect(readFileSync(join(VIEWS, 'partials/app-head.stx'), 'utf8')).toContain('{!! typeof THEME_STYLE !== \'undefined\' ? THEME_STYLE : \'\' !!}')
    const pages = walk(join(VIEWS, 'dashboard')).filter(f => readFileSync(f, 'utf8').includes('app-head.stx'))
    expect(pages.length).toBeGreaterThanOrEqual(20)
    const wrong: string[] = []
    for (const file of pages) {
      const server = /<script server>([\s\S]*?)<\/script>/.exec(readFileSync(file, 'utf8'))?.[1] ?? ''
      const calls = [...server.matchAll(/^\s*(useHead|useSeoMeta)\((.*)$/gm)]
      if (!server.includes('const THEME_STYLE = themeStyleTag(') || !calls[0]?.[2].startsWith('themeHead('))
        wrong.push(relative(VIEWS, file))
    }
    expect(wrong).toEqual([])
  })
})

/**
 * Up, degraded and down pills, and the error flash, are 0.78rem status text on
 * the status colour's own soft tint. Checked here with its own colour maths,
 * not webTheme's: P3 channels, `color-mix(in srgb, a N%, b)` mixed per channel,
 * WCAG 2 luminance from the P3 matrix.
 */
type Rgba = [number, number, number, number]
function color(value: string): Rgba {
  const mixed = value.match(/^color-mix\(in srgb, (color\([^)]+\)) (\d+)%, (transparent|color\([^)]+\))\)$/)
  if (mixed) {
    const a = color(mixed[1]!)
    const w = Number(mixed[2]) / 100
    if (mixed[3] === 'transparent')
      return [a[0], a[1], a[2], a[3] * w]
    const b = color(mixed[3]!)
    return [0, 1, 2].map(i => a[i]! * w + b[i]! * (1 - w)).concat(1) as Rgba
  }
  const p3 = value.match(/^color\(display-p3 ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/)
  if (!p3)
    throw new Error(`unreadable colour ${value}`)
  return [Number(p3[1]), Number(p3[2]), Number(p3[3]), p3[4] ? Number(p3[4]) : 1]
}
const flat = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map(i => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as Rgba
const lum = ([r, g, b]: Rgba) => [r, g, b].map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2289746, 0.6917385, 0.0792869][i]!, 0)
const ratio = (a: Rgba, b: Rgba) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)

describe('status pills stay legible in every theme (#78)', () => {
  test('up, degraded and down text reaches 4.5:1 on its pill, on the page and on a card', () => {
    const misses: string[] = []
    for (const scheme of ['light', 'dark'] as const) {
      for (const { value } of themeOptions(scheme)) {
        const t = themeTokens(paletteFor(scheme, value))
        const page = color(t['--bg']!)
        const card = flat(color(t['--surface']!), page)
        for (const [ink, soft] of [['--success', '--success-soft'], ['--amber', '--amber-soft'], ['--danger', '--danger-soft']] as const) {
          for (const [where, base] of [['page', page], ['card', card]] as const) {
            const pill = flat(color(t[soft]!), base)
            const r = ratio(flat(color(t[ink]!), pill), pill)
            if (r < 4.5)
              misses.push(`${value} ${ink} on its pill on the ${where}: ${r.toFixed(2)}`)
          }
        }
      }
    }
    expect(misses).toEqual([])
  })

  test('a palette whose colours already read keeps them exactly', () => {
    const p = paletteFor('dark', 'abyssal-trench')
    const t = themeTokens(p)
    expect(t['--success']).toBe(p.success)
    expect(t['--amber']).toBe(p.warning)
    expect(t['--success-soft']).toBe(`color-mix(in srgb, ${p.success} 14%, transparent)`)
  })

  test('a colour that would not read moves toward the body text, never past 40%', () => {
    for (const scheme of ['light', 'dark'] as const) {
      for (const { value } of themeOptions(scheme)) {
        const t = themeTokens(paletteFor(scheme, value))
        for (const ink of ['--success', '--amber', '--danger']) {
          const nudge = t[ink]!.match(/^color-mix\(in srgb, .+ (\d+)%, (.+)\)$/)
          if (!nudge)
            continue
          expect(Number(nudge[1])).toBeGreaterThanOrEqual(60)
          expect(nudge[2]).toBe(paletteFor(scheme, value).content)
        }
      }
    }
  })
})

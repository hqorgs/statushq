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

import type { DesktopScheme, DesktopThemeSwatch, RexDesktopPalette } from '@stacksjs/stx/native/desktop'
import { paletteFor, themeOptions, themeSwatches } from '@stacksjs/stx/native/desktop'

/**
 * The Rex theme catalog on the web dashboard (hqorgs/statushq#78, ported from
 * hqorgs/loghq#68 and hqorgs/bughq#78).
 *
 * stx ships the 41 Rex palettes (14 light, 27 dark). Every HQ app offers the
 * same catalog and differs only in its default. statushq's default is the pair
 * its macOS app opens with (resources/native/desktop/appearance.ts), and a unit
 * test keeps the two from drifting.
 *
 * The choice lives in two cookies, one per scheme, so the server themes the
 * very first paint. Every dashboard page sets `THEME_STYLE` and
 * partials/app-head.stx prints it. The sun/moon toggle still decides which of
 * the two is showing, because the overrides follow the same light and dark
 * selectors as config/css.ts `paletteCss()`.
 */
export const THEME_DEFAULTS = { light: 'orchard-breeze', dark: 'moss-cathedral' } as const

export const THEME_COOKIES: Record<DesktopScheme, string> = {
  light: 'statushq_theme_light',
  dark: 'statushq_theme_dark',
}

/** One year, in seconds. The choice is a preference, not a session. */
export const THEME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

/**
 * Only the dashboard is themed. Marketing and public status pages share the
 * `default` layout group and the same token names, so the overrides are keyed
 * to the dashboard's own nav, which no other surface renders.
 */
export const THEMED_ROOT = ':root:has(nav.app-nav)'

type Cookies = Record<string, string | undefined> | null | undefined

const KNOWN: Record<DesktopScheme, Set<string>> = {
  light: new Set(themeOptions('light').map(o => o.value)),
  dark: new Set(themeOptions('dark').map(o => o.value)),
}

/** True when `id` is a catalog theme for `scheme`. */
export function isThemeId(scheme: DesktopScheme, id: unknown): id is string {
  return typeof id === 'string' && KNOWN[scheme].has(id)
}

/** The theme ids to render, from a cookie map. Anything unknown is the default. */
export function resolveThemeIds(cookies: Cookies): Record<DesktopScheme, string> {
  const light = cookies?.[THEME_COOKIES.light]
  const dark = cookies?.[THEME_COOKIES.dark]
  return {
    light: isThemeId('light', light) ? light : THEME_DEFAULTS.light,
    dark: isThemeId('dark', dark) ? dark : THEME_DEFAULTS.dark,
  }
}

const tint = (color: string, percent: number): string => `color-mix(in srgb, ${color} ${percent}%, transparent)`

type Rgba = [number, number, number, number]

/** A palette colour as channels: Display P3 or hex, as stx writes them. */
function channels(color: string): Rgba {
  const p3 = color.match(/^color\(display-p3 ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/)
  if (p3)
    return [Number(p3[1]), Number(p3[2]), Number(p3[3]), p3[4] ? Number(p3[4]) : 1]
  const hex = color.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i)
  if (!hex)
    throw new Error(`unreadable palette colour: ${color}`)
  const at = (i: number) => Number.parseInt(hex[1]!.slice(i, i + 2), 16) / 255
  return [at(0), at(2), at(4), hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1]
}

/** `top` laid over the opaque `under`, at `alpha` times its own opacity. */
function over(top: Rgba, under: Rgba, alpha = 1): Rgba {
  const a = top[3] * alpha
  return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]
}

function luminance([r, g, b]: Rgba): number {
  const linear = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  // The luminance row of the Display P3 (D65) to XYZ matrix.
  return 0.2289746 * linear(r) + 0.6917385 * linear(g) + 0.0792869 * linear(b)
}

/** WCAG 2 contrast ratio of two opaque colours. */
function contrastRatio(a: Rgba, b: Rgba): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/**
 * Status text sits on its own soft tint: the up, degraded and down pills and
 * the error flash, at 0.78rem. With the tint under it, Rex's status colour
 * fell to 3.7:1 in some palettes, and in a few dark ones the bare red is only
 * just 4.5:1 on a card. So the tint keeps its designed strength, and where the
 * colour would not read on it, the colour is mixed toward the palette's own
 * body text, two percent at a time, until it does, on the page and on a card.
 * A little margin covers the browser mixing in sRGB where this mixes in P3.
 */
const PILL_CONTRAST = 4.6

function mix(a: Rgba, b: Rgba, towardB: number): Rgba {
  return [0, 1, 2].map(i => a[i]! * (1 - towardB) + b[i]! * towardB).concat(1) as Rgba
}

function legible(color: string, ink: string, bases: Rgba[], tintPercent: number): string {
  const own = channels(color)
  const body = channels(ink)
  for (let percent = 0; percent <= 60; percent += 2) {
    const fg = mix(own, body, percent / 100)
    const reads = bases.every(base => contrastRatio(fg, base) >= PILL_CONTRAST && contrastRatio(fg, over(own, base, tintPercent / 100)) >= PILL_CONTRAST)
    if (reads)
      return percent === 0 ? color : `color-mix(in srgb, ${color} ${100 - percent}%, ${ink})`
  }
  return ink
}

/**
 * A palette mapped onto statushq's color tokens (config/css.ts `paletteCss()`).
 * Every dashboard rule reads its colors through these.
 *
 * Left alone on purpose: `--violet` (one chart series, not a role), the
 * shadow, radii and fonts, and the `--stx-syntax-*` set, which already follows
 * the toggle and is tuned for contrast.
 */
export function themeTokens(p: RexDesktopPalette): Record<string, string> {
  const dark = p.appearance === 'dark'
  const page = channels(p.terminalBackground)
  const card = over(channels(p.surfaceRaised), page)
  return {
    'color-scheme': p.appearance,
    '--bg': p.terminalBackground,
    '--surface': p.surfaceRaised,
    // A recessed surface inside a panel: the panel nudged toward the ink.
    '--surface-2': `color-mix(in oklab, ${p.content} ${dark ? 6 : 4}%, ${p.surfaceRaised})`,
    '--fg': p.content,
    '--muted': p.contentSecondary,
    '--border': p.strokeSubtle,
    '--border-strong': tint(p.content, dark ? 16 : 18),
    '--accent': p.accentSolid,
    '--accent-fg': p.accentOnSolid,
    '--accent-soft': tint(p.accentSolid, dark ? 14 : 9),
    // Up, degraded and down: the status colors every monitor, badge and chart uses.
    '--success': legible(p.success, p.content, [page, card], dark ? 14 : 12),
    '--success-soft': tint(p.success, dark ? 14 : 12),
    '--amber': legible(p.warning, p.content, [page, card], dark ? 13 : 12),
    '--amber-soft': tint(p.warning, dark ? 13 : 12),
    '--danger': legible(p.danger, p.content, [page, card], dark ? 12 : 9),
    '--danger-soft': tint(p.danger, dark ? 12 : 9),
  }
}

function block(selector: string, tokens: Record<string, string>): string {
  const body = Object.entries(tokens).map(([k, v]) => `${k}: ${v};`).join(' ')
  return `${selector} { ${body} }`
}

/**
 * The stylesheet for one light/dark pair, under the dashboard root and the
 * same three cases as `paletteCss()`: light by default, dark when the system
 * asks for it unless the toggle says light, and dark when the toggle says so.
 */
export function themeCss(ids: Record<DesktopScheme, string>): string {
  const light = themeTokens(paletteFor('light', ids.light, THEME_DEFAULTS))
  const dark = themeTokens(paletteFor('dark', ids.dark, THEME_DEFAULTS))
  return [
    block(THEMED_ROOT, light),
    `@media (prefers-color-scheme: dark) { ${block(`${THEMED_ROOT}:not([data-theme="light"])`, dark)} }`,
    block(`${THEMED_ROOT}[data-theme="dark"]`, dark),
  ].join('\n')
}

export interface ThemeHead {
  meta: { 'name': string, 'content': string, 'media'?: string, 'data-stx-theme-meta': '1' }[]
}

/**
 * The `useHead()` part: a `theme-color` per scheme, so a phone's browser bar
 * matches the theme.
 *
 * stx prints its own `color-scheme` and `theme-color` metas unless the page
 * already has one marked `data-stx-theme-meta`, so ours carry that mark.
 * Call this BEFORE any other useHead or useSeoMeta on the page: stx merges
 * metas by name, and a later call's merge drops the second `theme-color`
 * (stacksjs/stx#2364).
 *
 * The token overrides do NOT go through useHead, whose `style` entries never
 * reach the page (found in loghq#68). They are printed raw instead.
 */
export function themeHead(cookies: Cookies): ThemeHead {
  const ids = resolveThemeIds(cookies)
  return {
    meta: [
      { 'name': 'color-scheme', 'content': 'light dark', 'data-stx-theme-meta': '1' },
      { 'name': 'theme-color', 'content': paletteFor('light', ids.light, THEME_DEFAULTS).backgroundHex, 'media': '(prefers-color-scheme: light)', 'data-stx-theme-meta': '1' },
      { 'name': 'theme-color', 'content': paletteFor('dark', ids.dark, THEME_DEFAULTS).backgroundHex, 'media': '(prefers-color-scheme: dark)', 'data-stx-theme-meta': '1' },
    ],
  }
}

/** The token overrides as a <style> tag, for partials/app-head.stx to print. */
export function themeStyleTag(cookies: Cookies): string {
  return `<style data-statushq-theme>${themeCss(resolveThemeIds(cookies))}</style>`
}

export interface ThemeCard {
  id: string
  name: string
  scheme: DesktopScheme
  isDefault: boolean
  /** Precomputed for the template, which should not branch inside attributes. */
  cls: string
  pressed: 'true' | 'false'
  /** Inline custom properties for the swatch: background, ink, accent, three ANSI hues. */
  style: string
}

/** The picker's cards for one scheme, the default first. */
export function themeCards(scheme: DesktopScheme, selected: string): ThemeCard[] {
  return themeSwatches(scheme, THEME_DEFAULTS).map((s: DesktopThemeSwatch) => ({
    id: s.id,
    name: s.name,
    scheme,
    isDefault: s.isDefault,
    cls: s.id === selected ? 'theme-card is-on' : 'theme-card',
    pressed: s.id === selected ? 'true' : 'false',
    style: `--sw-bg: ${s.backgroundHex}; --sw-ink: ${s.foregroundHex}; --sw-accent: ${s.accentSolid}; --sw-a: ${s.ansi[1] ?? s.accentSolid}; --sw-b: ${s.ansi[2] ?? s.accentSolid}; --sw-c: ${s.ansi[4] ?? s.accentSolid};`,
  }))
}

/** The display name of a catalog theme. */
export function themeName(scheme: DesktopScheme, id: string): string {
  return themeOptions(scheme).find(o => o.value === id)?.label ?? id
}

/** The Set-Cookie value that stores `id` for `scheme`. */
export function themeCookie(scheme: DesktopScheme, id: string, secure: boolean): string {
  return `${THEME_COOKIES[scheme]}=${encodeURIComponent(id)}; path=/; max-age=${THEME_COOKIE_MAX_AGE}; samesite=lax${secure ? '; secure' : ''}`
}

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'
import theme from '../../config/css'
import { INTERACTION_CSS, INTERACTION_SHORTCUTS } from '../../resources/data/interaction-css'

/**
 * The interaction contract: how links and controls move between rest, hover,
 * press and focus. scripts/validate-interactions.ts measures the built pages
 * in Chrome; this pins the stylesheet rules that make those measurements pass.
 */
const source = readFileSync(new URL('../../config/css.ts', import.meta.url), 'utf8')
const flat = (css: string) => css.replace(/\s+/g, ' ')
const sheet = flat(source)
const preflights = ((theme as { preflights?: { getCSS: () => string }[] }).preflights ?? []).map(entry => entry.getCSS())

describe('the interaction baseline', () => {
  it('is registered right after the palette, ahead of every sheet that refines it', () => {
    expect(preflights.indexOf(INTERACTION_CSS)).toBe(1)
  })

  it('declares one 150ms ease-in-out token and eases paint, never layout', () => {
    const css = flat(INTERACTION_CSS)
    expect(css).toContain('html { --t-interactive: 150ms ease-in-out; }')
    expect(css).toContain('transition-duration: 150ms; transition-timing-function: ease-in-out;')
    expect(css).not.toMatch(/transition-property:[^;]*\b(width|height)\b/)
  })

  it('ships the link shortcuts', () => {
    const shortcuts = (theme as { shortcuts?: Record<string, string> }).shortcuts ?? {}
    for (const name of Object.keys(INTERACTION_SHORTCUTS))
      expect(shortcuts[name]).toBe(INTERACTION_SHORTCUTS[name as keyof typeof INTERACTION_SHORTCUTS])
  })
})

describe('the site, app and auth controls', () => {
  it('buttons fill and cast a shadow on hover, not only a new border, in both sheets', () => {
    const hover = '.button:hover:not(:disabled, [aria-disabled="true"]) { border-color: var(--fg); background: color-mix(in srgb, var(--fg) 5%, var(--surface)); box-shadow: 0 6px 18px -12px rgba(0, 0, 0, 0.45); }'
    expect(sheet.split(hover).length - 1).toBe(2)
  })

  it('buttons lift and press only with motion allowed, and never while disabled', () => {
    const motion = '@media (prefers-reduced-motion: no-preference) { .button:hover:not(:disabled, [aria-disabled="true"]) { translate: 0 -1px; } .button:active:not(:disabled, [aria-disabled="true"]) { translate: 0 0; scale: 0.985; } }'
    expect(sheet.split(motion).length - 1).toBe(2)
    expect(sheet).not.toContain('.button:active { transform: translateY(1px); }')
  })

  it('primary buttons glow and theme toggles tint and press', () => {
    expect(sheet).toContain('box-shadow: 0 8px 22px -10px color-mix(in srgb, var(--accent) 70%, transparent); }')
    expect(sheet).toContain('.theme-toggle:hover { border-color: var(--border-strong); background: var(--surface-2); }')
    expect(sheet).toContain('@media (prefers-reduced-motion: no-preference) { .theme-toggle:active { scale: 0.97; } }')
  })

  it('the brand fades, feature cards tint and rise, FAQ rows warm', () => {
    expect(sheet).toContain('a.brand:hover { opacity: 0.85; }')
    expect(sheet).toContain('a.feature-card:hover { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 4%, var(--surface));')
    expect(sheet).toContain('.faq-item summary:hover { color: var(--accent); }')
  })

  it('auth, table and bundle links grow an underline at a 4px offset', () => {
    expect(sheet).toContain('.alt a:hover, .sub a:hover { text-decoration-color: currentColor; }')
    expect(sheet).toContain('.table-note a:hover { text-decoration-color: currentColor; color: var(--fg); }')
    expect(sheet).toContain('.bundle-note a:hover { text-decoration-color: currentColor; }')
  })
})

describe('the homepage controls', () => {
  it('pills ease colour, depth and motion, lift, press and nudge their disc', () => {
    expect(sheet).toContain('.cta-pill { transition: color var(--t-interactive, 150ms ease-in-out), background-color var(--t-interactive, 150ms ease-in-out), border-color var(--t-interactive, 150ms ease-in-out), box-shadow var(--t-interactive, 150ms ease-in-out), translate var(--t-interactive, 150ms ease-in-out), scale var(--t-interactive, 150ms ease-in-out); }')
    expect(sheet).toContain('.cta-pill:hover { translate: 0 -1px; } .cta-pill:active { translate: 0 0; scale: 0.985; } .cta-pill:hover .cta-pill-disc, .text-link:hover i { translate: 2px 0; }')
    expect(sheet).toContain('.cta-pill--ghost:hover { border-color: color-mix(in srgb, currentColor 30%, transparent);')
  })

  it('reduced motion keeps the fades and has the last word', () => {
    const block = sheet.slice(sheet.indexOf('Rex interaction'))
    const reduce = block.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(reduce).toBeGreaterThan(0)
    expect(block.slice(reduce)).toContain('.cta-pill { transition: color var(--t-interactive, 150ms ease-in-out), background-color var(--t-interactive, 150ms ease-in-out), border-color var(--t-interactive, 150ms ease-in-out), box-shadow var(--t-interactive, 150ms ease-in-out); }')
  })
})

describe('the sweep through buddy serve, signed in', () => {
  const sheet = flat(preflights.join('\n'))
  const view = (path: string) => readFileSync(new URL(`../../resources/${path}`, import.meta.url), 'utf8')

  it('fades the dashboard brand and fills the theme cards on hover', () => {
    expect(sheet).toContain('a.brand:hover { opacity: 0.85; }')
    expect(sheet).toContain('.theme-card:hover { border-color: var(--border-strong); background: var(--surface-2); }')
    expect(sheet).toContain('transition: border-color var(--t-interactive), background-color var(--t-interactive);')
  })

  it('gives the nav account link, the status page link and the comparison link a hover', () => {
    expect(view('views/partials/app-nav.stx')).toContain('no-underline text-inherit link-fade" aria-label="Account security"')
    expect(view('views/dashboard/status-pages/[id].stx')).toContain('mono link-underline" href="/status/{{ statusPage.slug }}"')
    expect(view('views/features/server-monitoring.stx')).toContain('<StxLink class="font-semibold text-[var(--fg)] link-underline" to="/compare">')
  })

  it('fills the monitor settings disclosure on hover', () => {
    expect(view('views/dashboard/monitors/[id].stx')).toContain('<summary class="cursor-pointer hover:bg-[var(--surface-2)] [transition:background-color_150ms_ease-in-out] card-head">')
  })

  it('names the chosen date preset with aria-current', () => {
    expect(view('components/DateRangePicker.stx').match(/:aria-current="pickIsActive\(/g)?.length).toBe(7)
  })
})

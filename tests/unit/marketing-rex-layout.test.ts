/**
 * The Rex-style homepage: server-side highlighting, the scene's timing data,
 * and the CSS contract index.stx relies on.
 *
 * The homepage ships no script of its own. Tabs, the workflow accordion and
 * Play/Pause are radios and a checkbox that config/css.ts drives with
 * `:checked` sibling selectors, so an id that drifts between the data, the
 * markup and the stylesheet breaks a control silently. These tests pin that
 * contract, the line budgets that keep the terminal panes from clipping, the
 * no-dash rule, and the utilities the page uses.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateCss } from '@stacksjs/stx'
import theme, { HOME_STEP_IDS, HOME_TAB_IDS } from '../../config/css'
import { escapeHtml, highlightCli, highlightConfig, highlightProbe, visibleText } from '../../resources/data/highlight'
import {
  BEATS,
  heroIncident,
  heroProbes,
  LEFT_BUDGET,
  monitorTabs,
  phoneBanner,
  phoneUpdates,
  pillars,
  RIGHT_BUDGET,
  timed,
  typingDuration,
  UPTIME_DAYS,
  uptimeBars,
  workflowSteps,
} from '../../resources/data/home'

const ROOT = join(import.meta.dir, '../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
const INDEX = read('resources/views/index.stx')
const CSS = ((theme as { preflights?: { getCSS: () => string }[] }).preflights ?? []).map(p => p.getCSS()).join('\n')
const HOME_START = CSS.indexOf('.home-bento')
const DASHES = /[\u2013\u2014]/

describe('server-side highlighting', () => {
  test('escapes markup before it is wrapped', () => {
    // Quotes stay literal on purpose: the output only ever lands in element
    // content, and the string tokenizers match on the quote characters.
    expect(escapeHtml('<a href="x">&</a>')).toBe('&lt;a href="x"&gt;&amp;&lt;/a&gt;')
    expect(highlightCli('echo "<script>"')).not.toContain('<script>')
    expect(highlightConfig('note: <b>')).not.toContain('<b>')
  })

  test('the visible text survives highlighting unchanged', () => {
    const cli = 'curl -fsS https://statushq.org/api/ping/abc # every minute'
    expect(visibleText(highlightCli(cli))).toBe(cli)
    const config = 'CONSENSUS_SINGLE_LOCATION_CONFIRMATIONS=2'
    expect(visibleText(highlightConfig(config))).toBe(config)
  })

  test('tokens get their classes', () => {
    const cli = highlightCli('curl -fsS statushq.org/api/ping/7f3a9c')
    expect(cli).toContain('<span class="tok-cmd">curl</span>')
    expect(cli).toContain('<span class="tok-flag">-fsS</span>')
    expect(highlightConfig('interval: 30s')).toContain('tok-prop')
    expect(highlightConfig('# a comment')).toContain('tok-com')
  })

  test('a probe row carries its state on the badge', () => {
    const html = highlightProbe({ verb: 'GET', target: 'api.example.com', result: '503', time: '2.1s', state: 'fail' })
    expect(html).toContain('probe-badge--fail')
    expect(visibleText(html)).toBe('GETapi.example.com5032.1s')
  })
})

describe('scene timing', () => {
  test('typing time scales with length and stays within bounds', () => {
    expect(typingDuration(1)).toBe(260)
    expect(typingDuration(200)).toBe(900)
    const line = timed('hello', 120)
    expect(line.chars).toBe(5)
    expect(line.style).toBe(`--delay:120ms;--chars:5;--dur:${typingDuration(5)}ms`)
  })

  test('the story runs in order: checks, slowdown, incident, notify, fix, resolved', () => {
    const order = [BEATS.checks, BEATS.slow, BEATS.assert, BEATS.confirm, BEATS.incident, BEATS.notify, BEATS.fix, BEATS.resolved]
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    const delays = heroProbes.map(line => line.delayMs)
    expect([...delays].sort((a, b) => a - b)).toEqual(delays)
  })

  test('left-pane lines fit 44 characters and right-pane lines fit 28', () => {
    const left = [
      ...heroProbes,
      ...monitorTabs.flatMap(tab => tab.lines),
      ...workflowSteps.flatMap(step => step.output),
    ]
    const right = [...heroIncident, ...phoneUpdates]
    for (const line of left) expect({ line: line.text, over: line.text.length > LEFT_BUDGET }).toEqual({ line: line.text, over: false })
    for (const line of right) expect({ line: line.text, over: line.text.length > RIGHT_BUDGET }).toEqual({ line: line.text, over: false })
  })

  test('the status banner ends on one final state, all clear', () => {
    const finals = phoneBanner.filter(state => state.final)
    expect(finals).toHaveLength(1)
    expect(finals[0].tone).toBe('ok')
  })

  test('90 days of uptime: 89 bars plus today', () => {
    expect(uptimeBars).toHaveLength(UPTIME_DAYS - 1)
  })
})

describe('the CSS-only controls', () => {
  test('monitor tabs match the ids the stylesheet styles', () => {
    expect(monitorTabs.map(tab => tab.id)).toEqual([...HOME_TAB_IDS])
    for (const id of HOME_TAB_IDS)
      expect(CSS).toContain(`#mt-${id}:checked ~ .tabs-ui .tab-panel[data-tab="${id}"]`)
  })

  test('workflow steps match the ids the stylesheet styles', () => {
    expect(workflowSteps.map(step => step.id)).toEqual([...HOME_STEP_IDS])
    expect(workflowSteps.map(step => step.num)).toEqual(['01', '02', '03', '04', '05', '06'])
    for (const id of HOME_STEP_IDS)
      expect(CSS).toContain(`#wf-${id}:checked ~ .wf-grid .wf-out[data-step="${id}"]`)
  })

  test('the markup renders the radios before the UI they drive', () => {
    expect(INDEX.indexOf('id="mt-{{ tab.id }}"')).toBeLessThan(INDEX.indexOf('<div class="tabs-ui">'))
    expect(INDEX.indexOf('id="wf-{{ step.id }}"')).toBeLessThan(INDEX.indexOf('<div class="wf-grid">'))
    expect(INDEX.indexOf('id="hero-pause"')).toBeLessThan(INDEX.indexOf('hero-desktop-card'))
  })

  test('Play/Pause pauses both the desktop and the phone pane', () => {
    expect(CSS).toMatch(/\.hero-pause-input:checked ~ \.hero-backdrop \*[^{]*\{[^}]*animation-play-state:\s*paused/)
    expect(INDEX).toContain('class="bento-pane hero-backdrop hero-desktop-card"')
    expect(INDEX).toContain('class="bento-pane hero-backdrop hero-phone-card"')
  })

  test('reduced motion shows every line finished and hides the pause control', () => {
    const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)', HOME_START))
    expect(block).toMatch(/\.typed \{\s*animation: none;/)
    expect(block).toContain('.hero-pause-btn { display: none; }')
  })

  test('a typed line rests on its finished state, not on the animation fill', () => {
    const rule = CSS.slice(CSS.indexOf('  .typed {', HOME_START), CSS.indexOf('}', CSS.indexOf('  .typed {', HOME_START)))
    expect(rule).not.toContain('clip-path: inset(0 100%')
    expect(rule).toContain('backwards')
    expect(rule).not.toMatch(/\bboth\b|\bforwards\b/)
  })
})

describe('first paint stays cheap and readable', () => {
  // Lighthouse mobile scored 90 with every band and the stacked hero panes
  // animating offscreen, and 96 on accessibility for three muted labels.
  test('offscreen bands and the stacked hero panes skip rendering', () => {
    expect(CSS).toMatch(/#features, #how \{\s*content-visibility: auto;\s*contain-intrinsic-size: auto \d+px;/)
    // Not the pricing, FAQ or CTA bands: their pills transition colour, and a
    // skipped subtree freezes transitions mid-way on a theme switch.
    expect(CSS).not.toContain('.home-bento > :not(.home-hero) {')
    expect(CSS).toMatch(/\.hero-desktop-card, \.hero-phone-card \{\s*content-visibility: auto;/)
  })

  test('the wallpaper has a solid base color for contrast checks', () => {
    expect(CSS).toMatch(/\.hero-backdrop \{[^}]*linear-gradient[^}]*background-color: #1c46b8;/)
  })

  test('the muted hero labels keep AA contrast', () => {
    expect(CSS).toContain('.upd-body { color: rgba(214, 228, 221, 0.82); }')
    expect(CSS).toMatch(/\.phone-url \{[^}]*color: rgba\(11, 15, 13, 0\.68\)/)
    expect(CSS).toMatch(/\.phone-updates-title \{[^}]*color: rgba\(11, 15, 13, 0\.68\)/)
  })
})

describe('the page contract', () => {
  test('no client script of its own', () => {
    const marketing = INDEX.slice(INDEX.indexOf('<div class="site-content">'), INDEX.indexOf('<footer class="site-footer'))
    expect(marketing).not.toContain('<script')
  })

  test('keeps #pricing for the nav and footer, the FAQ JSON-LD and the home layout', () => {
    expect(INDEX).toContain('id="pricing"')
    expect(INDEX).toContain('FAQPage')
    expect(INDEX).toContain('@extends(\'layouts/home\')')
  })

  test('internal pillar links go through StxLink, the external one opens a new tab', () => {
    expect(pillars.filter(p => p.href.startsWith('http')).every(p => p.href.startsWith('https://github.com/'))).toBe(true)
    expect(INDEX).toContain('<StxLink class="pillar" to="{{ pillar.href }}">')
    expect(INDEX).toContain('<a class="pillar" href="{{ pillar.href }}" target="_blank" rel="noopener">')
  })

  test('no em or en dashes in the homepage, its data or its stylesheet', () => {
    for (const path of ['resources/views/index.stx', 'resources/data/home.ts', 'resources/data/highlight.ts', 'tests/unit/marketing-rex-layout.test.ts'])
      expect({ path, dash: DASHES.test(read(path)) }).toEqual({ path, dash: false })
    const homeCss = CSS.slice(CSS.indexOf('.home {'), CSS.indexOf('@media (prefers-reduced-motion: reduce)', HOME_START) + 400)
    expect(DASHES.test(homeCss)).toBe(false)
  })
})

describe('utility CSS pinning', () => {
  test('every utility class on the homepage generates a rule', async () => {
    const UTILITY = /^(?:[a-z]+:)*-?(?:flex|grid|block|hidden|items-|justify-|gap-|p[xytrbl]?-|m[xytrbl]?-|w-|h-|text-|font-|bg-|border|rounded|sr-only)/
    const classes = [...INDEX.matchAll(/class="([^"{}]+)"/g)].flatMap(m => m[1].split(/\s+/)).filter(c => UTILITY.test(c))
    const unique = [...new Set(classes)]
    const css = await generateCss(`<div class="${unique.join(' ')}"></div>`)
    const missing = unique.filter(c => !css.includes(c.replace(/[:.[\]/%]/g, ch => `\\${ch}`)))
    expect(missing).toEqual([])
  })

  test('the hugeicons the page and its scene data use generate', async () => {
    const source = INDEX + read('resources/data/home.ts')
    const icons = [...new Set([...source.matchAll(/i-hugeicons-[a-z0-9-]+/g)].map(m => m[0]))]
    expect(icons.length).toBeGreaterThan(5)
    const css = await generateCss(`<i class="${icons.join(' ')}"></i>`)
    expect(icons.filter(icon => !css.includes(icon))).toEqual([])
  })
})

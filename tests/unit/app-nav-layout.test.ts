import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The dashboard's top bar (#75). At 1024px the logo shrank to 81px while its
 * text needed 117px and ran into "Overview", "Status pages" wrapped onto two
 * lines, and a long email pushed the row past the 1180px app shell at any
 * width. Measured in a browser at 390 to 1440px after the fix; these pin the
 * rules that fit it.
 */
const ROOT = join(import.meta.dir, '../..')
const css = readFileSync(join(ROOT, 'config/css.ts'), 'utf8')
const nav = readFileSync(join(ROOT, 'resources/views/partials/app-nav.stx'), 'utf8')

function rule(selector: string, from = 0): string {
  const at = css.indexOf(`${selector} {`, from)
  expect(at).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('dashboard top bar fits from phone to wide desktop (#75)', () => {
  test('the logo keeps its width and its name stays on one line', () => {
    expect(rule('    .brand')).toContain('flex-shrink: 0;')
    expect(rule('    .brand-name')).toContain('white-space: nowrap;')
  })

  test('tab labels never wrap and the tab row never shrinks', () => {
    expect(rule('    .app-links a')).toContain('white-space: nowrap;')
    expect(rule('    .app-links')).toContain('flex-shrink: 0;')
  })

  test('the email can truncate inside the account link', () => {
    expect(nav).toMatch(/<StxLink to="\/dashboard\/settings\/security" class="[^"]*\bmin-w-0\b/)
  })

  test('below the 1180px shell the email goes and tabs tighten; below 1000px they get their own row', () => {
    const mid = css.slice(css.indexOf('@media (max-width: 1180px)'))
    expect(mid.slice(0, mid.indexOf('}\n  }') + 1)).toContain('.app-user { display: none; }')
    const narrow = rule('      .app-nav-inner', css.indexOf('@media (max-width: 1000px)'))
    expect(narrow).toContain('flex-wrap: wrap;')
  })
})

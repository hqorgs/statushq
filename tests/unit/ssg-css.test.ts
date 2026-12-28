/**
 * Utility CSS for markup the static build never renders (hqorgs/statushq#23).
 *
 * Production runs `buddy serve`, which renders each request from source and
 * generates CSS for that HTML. These views keep utilities in branches a build
 * cannot see: the public status page and incident detail (dynamic routes), and
 * the homepage's host-access branch. So the guarantee that matters is that the
 * engine produces a rule for every utility they use, from their own source.
 *
 * The static build still ignores the `content` globs and generates CSS from
 * rendered pages only, so `dist/` lacks some of these. That is stx's to fix
 * (stacksjs/stx#2369) and is kept as a todo below.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateCss } from '@stacksjs/stx'

const ROOT = join(import.meta.dir, '../..')
const VIEWS = [
  'resources/views/status/[slug].stx',
  'resources/views/status/[slug]/incidents/[id].stx',
  'resources/views/index.stx',
  'resources/views/layouts/status.stx',
]

const UTILITY = /^(?:[a-z]+:)*-?(?:flex|grid|block|inline|hidden|items-|justify-|gap-|space-|p[xytrbl]?-|m[xytrbl]?-|w-|h-|min-|max-|text-|font-|leading-|tracking-|bg-|border|rounded|shadow|opacity-|z-|overflow|truncate|whitespace|underline|uppercase|sr-only|col-|row-|shrink|grow|self-|absolute|relative|fixed|sticky|antialiased|italic|transition|duration|cursor-|tabular)/

/** The literal utility classes in a view's `class="..."` attributes. */
function utilities(source: string): string[] {
  const found = new Set<string>()
  for (const [, list] of source.matchAll(/\bclass="([^"]*)"/g)) {
    for (const name of list!.split(/\s+/)) {
      if (name && !name.includes('{') && !name.includes('}') && UTILITY.test(name))
        found.add(name)
    }
  }
  return [...found]
}

const selector = (name: string) => `.${name.replace(/([:/.[\]%#()!,])/g, '\\$1')}`

describe('utility CSS for markup a build does not render (#23)', () => {
  test('crosswind is told to scan the view sources', async () => {
    const css = (await import('../../config/css')).default as { content: string[] }
    expect(css.content).toContain('./resources/views/**/*.{stx,html}')
  })

  for (const view of VIEWS) {
    test(`every utility in ${view} gets a rule from its own source`, async () => {
      const source = readFileSync(join(ROOT, view), 'utf8')
      const names = utilities(source)
      expect(names.length).toBeGreaterThan(0)
      const css = await generateCss(source)
      expect(names.filter(name => !css.includes(selector(name)))).toEqual([])
    })
  }

  test.todo('the static build covers the content globs too (stacksjs/stx#2369)')
})

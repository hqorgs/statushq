import { compileNativeBundle } from '@stacksjs/stx/native'
import { mountNativeScreen } from '@stacksjs/stx/native/testing'
import { expect, test } from 'bun:test'
import { resolve } from 'node:path'

const entries = {
  Monitors: 'resources/native/mobile/Monitors.stx',
  Main: 'resources/native/desktop/Main.stx',
}

for (const [screen, file] of Object.entries(entries)) {
  test(`${screen} introduces the app once and respects reduced motion`, async () => {
    const root = resolve(import.meta.dir, '../..')
    const { code } = await compileNativeBundle({
      root,
      screens: { [screen]: resolve(root, file) },
      initialScreen: screen,
      minify: true,
    })
    const platform = screen === 'Main' ? 'macos' as const : 'ios' as const
    const options = { platform, capabilities: ['animation', 'desktop'], native: () => ({}) }
    const app = mountNativeScreen(code, screen, options)
    try {
      await app.waitFor(() => !!app.byTestID('launch-intro'), 'initial wordmark')
      expect(app.byTestID('launch-intro')?.style.position).toBe('absolute')
      // The desktop splash holds for up to 2.6 s and fades for 0.4 s more.
      await app.waitFor(() => !app.byTestID('launch-intro'), 'intro dismissal', 4000)
      app.disappear()
      app.appear()
      await app.settle()
      expect(app.byTestID('launch-intro')).toBeUndefined()
    }
    finally {
      app.unmount()
    }

    const still = mountNativeScreen(code, screen, { ...options, reducedMotion: true })
    try {
      await still.settle()
      expect(still.byTestID('launch-intro')).toBeUndefined()
    }
    finally {
      still.unmount()
    }
  }, 15000)
}

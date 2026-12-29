import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { THEME_DEFAULTS } from '../../app/lib/webTheme'
import {
  colorContrastRatio,
  defaultThemes,
  desktopTheme,
  dressedDesktopTheme,
  lookFromMessage,
  mobileAppearance,
  paletteFor,
  selectedLook,
  selectedTheme,
  selectAppearanceMode,
  selectTheme,
  themeOptions,
} from '../../resources/native/desktop/appearance'

function withMockCraftStorage<T>(run: (store: Map<string, string>, posted: Array<Record<string, unknown>>) => T): T {
  const store = new Map<string, string>()
  const posted: Array<Record<string, unknown>> = []
  const prevCraft = (globalThis as Record<string, any>).craft
  ;(globalThis as Record<string, any>).craft = {
    storage: {
      getSync: (key: string) => store.get(key) ?? null,
      setSync: (key: string, val: string) => { store.set(key, val) },
    },
    desktop: {
      post: (payload: Record<string, unknown>) => { posted.push(payload) },
    },
  }
  try {
    return run(store, posted)
  }
  finally {
    ;(globalThis as Record<string, any>).craft = prevCraft
  }
}

describe('StatusHQ desktop and mobile appearance', () => {
  it('exposes the full 41-theme Rex catalog with Orchard Breeze and Moss Cathedral defaults matching web', () => {
    expect(defaultThemes).toEqual({ light: 'orchard-breeze', dark: 'moss-cathedral' })
    expect(defaultThemes).toEqual(THEME_DEFAULTS)
    expect(themeOptions('light').length).toBe(14)
    expect(themeOptions('dark').length).toBe(27)
    expect(paletteFor('light').id).toBe('orchard-breeze')
    expect(paletteFor('dark').id).toBe('moss-cathedral')
  })

  it('persists light and dark themes independently, syncs via lookFromMessage, and falls back safely on unknown IDs', () => {
    withMockCraftStorage((store, posted) => {
      expect(selectedTheme('light')).toBe('orchard-breeze')
      expect(selectedTheme('dark')).toBe('moss-cathedral')

      selectTheme('light', 'glacier-mint')
      expect(selectedTheme('light')).toBe('glacier-mint')
      expect(selectedTheme('dark')).toBe('moss-cathedral')
      expect(posted[0]).toMatchObject({ type: 'statushq:theme', scheme: 'light', id: 'glacier-mint' })
      expect(lookFromMessage(posted[0]!)).toMatchObject({ light: 'glacier-mint' })
      expect(desktopTheme('light', 'glacier-mint').pane.backgroundColor).toContain('color(display-p3')

      selectAppearanceMode('dark')
      expect(selectedLook().appearanceMode).toBe('dark')

      // Unknown or cross-scheme IDs fall back to that scheme's default without wiping the other scheme.
      store.set('statushq.desktop.theme.light', 'retired-palette-id')
      store.set('statushq.desktop.theme.dark', 'glacier-mint')
      expect(selectedTheme('light')).toBe('orchard-breeze')
      expect(selectedTheme('dark')).toBe('moss-cathedral')

      // Keeping a valid dark theme while corrupting only light leaves dark intact.
      store.set('statushq.desktop.theme.dark', 'abyssal-trench')
      expect(selectedTheme('light')).toBe('orchard-breeze')
      expect(selectedTheme('dark')).toBe('abyssal-trench')
    })
  })

  it('maintains WCAG AA readability for body text, primary labels, and status colors across all 41 Rex palettes', () => {
    for (const scheme of ['light', 'dark'] as const) {
      for (const option of themeOptions(scheme)) {
        const dt = dressedDesktopTheme(scheme, option.value, false)
        const mobile = mobileAppearance(scheme === 'dark', option.value)

        // Primary body text over canvas and card
        expect(colorContrastRatio(dt.content, dt.backgroundHex)).toBeGreaterThanOrEqual(4.5)
        expect(colorContrastRatio(dt.content, dt.surfaceRaised)).toBeGreaterThanOrEqual(4.5)

        // Primary CTA text over primary solid fill
        expect(colorContrastRatio(dt.accentOnSolid, dt.accentSolid)).toBeGreaterThanOrEqual(4.5)

        // Status text (up, degraded, down) on canvas and card across desktop & mobile
        for (const fg of [dt.good.color, dt.warn.color, dt.alert.color]) {
          expect(colorContrastRatio(fg, dt.backgroundHex)).toBeGreaterThanOrEqual(4.5)
          expect(colorContrastRatio(fg, dt.surfaceRaised)).toBeGreaterThanOrEqual(4.5)
        }
        expect(mobile.id).toBe(option.value)
        expect(mobile.goodText.color).toBe(dt.good.color)
        expect(mobile.warnText.color).toBe(dt.warn.color)
        expect(mobile.dangerText.color).toBe(dt.alert.color)
      }
    }
  })

  it('keeps native desktop and mobile screens free of colored side borders and legacy hardcoded section hexes', () => {
    const nativeDir = join(import.meta.dir, '../../resources/native')
    const files = [
      'desktop/Main.stx',
      'desktop/Settings.stx',
      'mobile/Monitors.stx',
      'mobile/Incidents.stx',
      'mobile/Settings.stx',
    ]
    for (const rel of files) {
      const source = readFileSync(join(nativeDir, rel), 'utf8')
      expect(source).not.toMatch(/border-l-(?:red|amber|emerald|green|blue|cyan|rose|indigo|yellow|orange)-/)
      expect(source).not.toContain('border-left-color:')
      expect(source).not.toContain('#0891b2')
      expect(source).not.toContain('#e11d48')
      expect(source).not.toContain('#4f46e5')
      expect(source).not.toContain('—')
      expect(source).not.toContain('–')
    }
  })
})

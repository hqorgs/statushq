import { describe, expect, it } from 'bun:test'
import {
  defaultThemes,
  desktopTheme,
  paletteFor,
  selectedTheme,
  selectTheme,
  themeOptions,
} from '../../resources/native/desktop/appearance'

describe('StatusHQ desktop appearance', () => {
  it('exposes the full 41-theme Rex catalog with StatusHQ green defaults', () => {
    expect(defaultThemes).toEqual({ light: 'orchard-breeze', dark: 'moss-cathedral' })
    expect(themeOptions('light').length).toBe(14)
    expect(themeOptions('dark').length).toBe(27)
    expect(paletteFor('light').id).toBe('orchard-breeze')
    expect(paletteFor('dark').id).toBe('moss-cathedral')
  })

  it('persists light and dark theme choices independently', () => {
    const store = new Map<string, string>()
    const prevCraft = (globalThis as Record<string, any>).craft
    const posted: Array<Record<string, unknown>> = []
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
      expect(selectedTheme('light')).toBe('orchard-breeze')
      expect(selectedTheme('dark')).toBe('moss-cathedral')
      selectTheme('light', 'glacier-mint')
      expect(selectedTheme('light')).toBe('glacier-mint')
      expect(posted[0]).toMatchObject({ type: 'statushq:theme', scheme: 'light', id: 'glacier-mint' })
      expect(desktopTheme('light', 'glacier-mint').pane.backgroundColor).toContain('color(display-p3')
    }
    finally {
      ;(globalThis as Record<string, any>).craft = prevCraft
    }
  })
})

import type {
  DesktopAppearanceMode,
  DesktopScheme,
  DesktopShortcutHintMode,
  DesktopSidebarIconMode,
  DesktopSidebarPosition,
} from '@stacksjs/stx/native/desktop'
import {
  createDesktopAppearance,
  dressDesktopTheme,
  sidebarIconColor,
  sidebarIconScreenStyle as stxSidebarIconScreenStyle,
  sidebarIconTile as stxSidebarIconTile,
} from '@stacksjs/stx/native/desktop'
import { getNativeAppearance, notifyOtherWindows, readCraftStorage, setNativeAppearance, writeCraftStorage } from '../desktop-sync'

export type Scheme = DesktopScheme

const BRAND_TINT_HEX = '#16a34a'
const DEFAULT_LIGHT_ID = 'orchard-breeze'
const DEFAULT_DARK_ID = 'moss-cathedral'

const appearance = createDesktopAppearance({
  storagePrefix: 'statushq',
  defaults: { light: DEFAULT_LIGHT_ID, dark: DEFAULT_DARK_ID },
  readStorage: readCraftStorage,
  writeStorage: writeCraftStorage,
  notifyOtherWindows,
})

export const defaultThemes = appearance.defaults
export const paletteFor = appearance.paletteFor
export const themeOptions = appearance.themeOptions
export const themeSwatches = appearance.themeSwatches
export const selectedTheme = appearance.selectedTheme
export const desktopTheme = appearance.desktopTheme
export const desktopThemeCss = appearance.cssVariables
export const selectedLook = appearance.look
export const lookFromMessage = appearance.lookFromMessage

export const interfaceOptions = appearance.interfaceOptions
export const sidebarIconModeOptions = appearance.sidebarIconModeOptions
export const selectedSidebarIconMode = appearance.selectedSidebarIconMode
export const selectSidebarIconMode = appearance.selectSidebarIconMode
export const selectedAppearanceMode = appearance.selectedAppearanceMode
export const selectedExtendedPalette = appearance.selectedExtendedPalette
export const selectExtendedPalette = appearance.selectExtendedPalette
export const selectedShortcutHintMode = appearance.selectedShortcutHintMode
export const selectShortcutHintMode = appearance.selectShortcutHintMode
export const selectedTintWindow = appearance.selectedTintWindow
export const selectTintWindow = appearance.selectTintWindow
export const selectedCompactSidebar = appearance.selectedCompactSidebar
export const selectCompactSidebar = appearance.selectCompactSidebar
export const selectedSidebarPosition = appearance.selectedSidebarPosition
export const selectSidebarPosition = appearance.selectSidebarPosition
export const sidebarIconUri = appearance.sidebarIconUri

const appearanceListeners = new Set<() => void>()

function emitAppearanceChange(): void {
  for (const listener of appearanceListeners) {
    try {
      listener()
    }
    catch {}
  }
}

/** Subscribe to Rex theme and appearance mode changes within the same native process. */
export function onAppearanceChange(listener: () => void): () => void {
  appearanceListeners.add(listener)
  return () => appearanceListeners.delete(listener)
}

export function selectTheme(scheme: DesktopScheme, value: string): string {
  const id = appearance.selectTheme(scheme, value)
  emitAppearanceChange()
  return id
}

export function selectAppearanceMode(mode: DesktopAppearanceMode): DesktopAppearanceMode {
  const saved = appearance.selectAppearanceMode(mode)
  void setNativeAppearance(saved)
  emitAppearanceChange()
  return saved
}

/** Reconciles stored appearance mode with the native macOS host on mount. */
export async function settleAppearanceMode(): Promise<DesktopAppearanceMode | null> {
  const hostMode = await getNativeAppearance()
  if (!hostMode)
    return null
  const stored = appearance.selectedAppearanceMode()
  if (hostMode !== stored)
    void setNativeAppearance(stored)
  return stored
}

/** Resolves the active scheme from a user appearance preference and OS color scheme. */
export function resolveScheme(mode: DesktopAppearanceMode, systemScheme: DesktopScheme): DesktopScheme {
  return mode === 'system' ? systemScheme : mode
}

type Rgba = [number, number, number, number]

function parseColorChannels(color: string): Rgba | null {
  const p3 = color.match(/^color\(display-p3 ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/)
  if (p3)
    return [Number(p3[1]), Number(p3[2]), Number(p3[3]), p3[4] ? Number(p3[4]) : 1]
  const hex = color.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i)
  if (!hex)
    return null
  const at = (i: number) => Number.parseInt(hex[1]!.slice(i, i + 2), 16) / 255
  return [at(0), at(2), at(4), hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1]
}

function compositeOver(top: Rgba, under: Rgba): Rgba {
  const a = top[3]
  return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]
}

function relativeLuminance([r, g, b]: Rgba): number {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2289746 * lin(r) + 0.6917385 * lin(g) + 0.0792869 * lin(b)
}

export function colorContrastRatio(fg: string, bg: string): number {
  const a = parseColorChannels(fg)
  const b = parseColorChannels(bg)
  if (!a || !b)
    return 0
  const base: Rgba = [b[0], b[1], b[2], 1]
  const top = a[3] < 1 ? compositeOver(a, base) : a
  const [l1, l2] = [relativeLuminance(top), relativeLuminance(base)]
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function formatColor([r, g, b]: Rgba): string {
  const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/**
 * Nudges a semantic status color toward the palette's body ink in 2% steps
 * only when needed to reach 4.5:1 WCAG AA readability on both card and pill
 * backgrounds (matching app/lib/webTheme.ts).
 */
export function ensureReadableStatusColor(
  color: string,
  ink: string,
  solidBases: string[],
  containerColor?: string,
  minContrast = 4.6,
): string {
  const own = parseColorChannels(color)
  const body = parseColorChannels(ink)
  const parsedSolids = solidBases.map(parseColorChannels).filter((c): c is Rgba => c !== null)
  if (!own || !body || parsedSolids.length === 0)
    return color
  const container = containerColor ? parseColorChannels(containerColor) : null
  const targets: Rgba[] = []
  for (const solid of parsedSolids) {
    const opaque: Rgba = [solid[0], solid[1], solid[2], 1]
    targets.push(opaque)
    if (container)
      targets.push(container[3] < 1 ? compositeOver(container, opaque) : [container[0], container[1], container[2], 1])
  }
  for (let pct = 0; pct <= 60; pct += 2) {
    const t = pct / 100
    const mixed: Rgba = [
      own[0] * (1 - t) + body[0] * t,
      own[1] * (1 - t) + body[1] * t,
      own[2] * (1 - t) + body[2] * t,
      1,
    ]
    const ok = targets.every((target) => {
      const [l1, l2] = [relativeLuminance(mixed), relativeLuminance(target)]
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05) >= minContrast
    })
    if (ok)
      return pct === 0 ? color : formatColor(mixed)
  }
  return ink
}

export function dressedDesktopTheme(scheme: DesktopScheme, id?: string | null, tint = true) {
  const resolvedId = id ?? appearance.selectedTheme(scheme)
  const base = dressDesktopTheme(appearance.desktopTheme(scheme, resolvedId), scheme, {
    style: tint ? 'glass' : 'classic',
    paneMaterial: tint ? 'glass' : 'regular',
    tint,
  })
  const surfaceBases = [base.backgroundHex, base.surfaceRaised]
  const goodColor = ensureReadableStatusColor(base.success, base.content, surfaceBases, base.successContainer)
  const warnColor = ensureReadableStatusColor(base.warning, base.content, surfaceBases, base.warningContainer)
  const alertColor = ensureReadableStatusColor(base.danger, base.content, surfaceBases, base.dangerContainer)
  return {
    ...base,
    good: { color: goodColor },
    warn: { color: warnColor },
    alert: { color: alertColor },
    goodTint: { backgroundColor: base.successContainer, borderColor: base.strokeSubtle },
    warnTint: { backgroundColor: base.warningContainer, borderColor: base.strokeSubtle },
    dangerTint: { backgroundColor: base.dangerContainer, borderColor: base.strokeSubtle },
  }
}

const mobileAppearanceCache = new Map<string, ReturnType<typeof buildMobileAppearance>>()

function buildMobileAppearance(dark: boolean, id?: string | null) {
  const scheme: DesktopScheme = dark ? 'dark' : 'light'
  const resolvedId = id ?? appearance.selectedTheme(scheme)
  const rex = dressedDesktopTheme(scheme, resolvedId, false)
  return {
    id: rex.id,
    name: rex.name,
    appearance: rex.appearance,
    backgroundHex: rex.backgroundHex,
    foregroundHex: rex.foregroundHex,
    accentHex: rex.accentSolid,
    accentTextHex: rex.accent,
    canvas: { backgroundColor: rex.terminalBackground },
    header: { backgroundColor: rex.surfaceRaised, borderColor: rex.strokeSubtle },
    card: { backgroundColor: rex.surfaceRaised, borderColor: rex.strokeSubtle },
    surface: { backgroundColor: rex.surfaceSubtle, borderColor: rex.strokeSubtle },
    field: { backgroundColor: rex.surfaceSubtle, borderColor: rex.strokeSubtle, color: rex.content },
    chip: { backgroundColor: rex.surfaceSubtle, borderColor: rex.strokeSubtle },
    chipActive: { backgroundColor: rex.accentSolid, borderColor: rex.accentSolid },
    accentChip: { backgroundColor: rex.accentContainer, borderColor: rex.accentRing },
    primaryBtn: { backgroundColor: rex.accentSolid },
    onPrimary: { color: rex.accentOnSolid },
    text: { color: rex.content },
    secondary: { color: rex.contentSecondary },
    accentText: { color: rex.accent },
    line: { borderColor: rex.strokeSubtle },
    goodChip: rex.goodTint,
    goodText: rex.good,
    warnChip: rex.warnTint,
    warnText: rex.warn,
    dangerChip: rex.dangerTint,
    dangerText: rex.alert,
    dotSuccess: rex.dotSuccess,
    dotWarning: rex.dotWarning,
    dotDanger: rex.dotDanger,
    dotMuted: rex.dotMuted,
  }
}

/** StatusHQ mobile screen surfaces derived from the shared 41-theme Rex catalog. */
export function mobileAppearance(dark: boolean, id?: string | null) {
  const scheme: DesktopScheme = dark ? 'dark' : 'light'
  const resolvedId = id ?? appearance.selectedTheme(scheme)
  const key = `${scheme}:${resolvedId}`
  const cached = mobileAppearanceCache.get(key)
  if (cached)
    return cached
  const built = buildMobileAppearance(dark, resolvedId)
  if (mobileAppearanceCache.size > 48)
    mobileAppearanceCache.clear()
  mobileAppearanceCache.set(key, built)
  return built
}

export function selectedMobileLook() {
  return appearance.look()
}

export function selectMobileAppearanceMode(mode: DesktopAppearanceMode): DesktopAppearanceMode {
  return selectAppearanceMode(mode)
}

export function selectMobileTheme(scheme: DesktopScheme, id: string): string {
  return selectTheme(scheme, id)
}

export type {
  DesktopAppearanceMode,
  DesktopShortcutHintMode,
  DesktopSidebarIconMode,
  DesktopSidebarPosition,
}

export const SIDEBAR_ICON_PATHS: Readonly<Record<string, string>> = {
  "incidents": "M20 9v2 M15 21v-5a5 5 0 0 1 10 0v5l2 2H13z M18 23a2 2 0 0 0 4 0",
  "monitors": "M10 18h5l3-9 4 16 3-10 2 3h3",
  "overview": "M12 10h6v5h-6z M22 10h6v5h-6z M12 19h6v5h-6z M22 19h6v5h-6z",
  "quotas": "M13 23a9 9 0 1 1 14 0 M20 11v1 M13 17h1 M26 17h1 M20 19l4-6 M21 19a1 1 0 1 1-2 0 1 1 0 1 1 2 0"
}

export function sidebarIcon(
  id: string,
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  active = false,
): string {
  const path = SIDEBAR_ICON_PATHS[id]
  return path
    ? appearance.sidebarIconUri(path, scheme, themeId, { mode, active })
    : `bundle://sidebar/${id}.svg`
}

export function sidebarIconPath(id: string): string {
  return SIDEBAR_ICON_PATHS[id] ?? ''
}

export function sidebarIconScreenStyle(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  active = false,
): Record<string, unknown> {
  const resolvedMode = mode ?? appearance.selectedSidebarIconMode()
  const palette = appearance.paletteFor(scheme, themeId)
  const isDefault = palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID
  return stxSidebarIconScreenStyle(scheme, palette, {
    mode: resolvedMode,
    active,
    tintHex: resolvedMode === 'theme' && isDefault ? BRAND_TINT_HEX : undefined,
  })
}

/**
 * One flat tile behind each sidebar glyph: the screen's own colour with no
 * bezel, border or bevel, so the glyph gets the whole tile instead of an
 * 11px corner of a framed screen.
 */
export function sidebarIconTileStyle(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  active = false,
): Record<string, unknown> {
  const screen = sidebarIconScreenStyle(scheme, themeId, mode, active)
  return { backgroundColor: screen.gradientVia ?? screen.gradientFrom }
}

export function sidebarIconStroke(
  scheme: DesktopScheme,
  themeId: string,
  mode?: DesktopSidebarIconMode,
  _active = false,
): string {
  const resolvedMode = mode ?? appearance.selectedSidebarIconMode()
  if (resolvedMode === 'rex-green')
    return '#a3efa1'
  if (resolvedMode === 'monochrome')
    return '#f1f5f9'
  const palette = appearance.paletteFor(scheme, themeId)
  if (palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID)
    return '#ffffff'
  return sidebarIconColor(palette, resolvedMode)
}

export function sidebarIconTile(scheme: DesktopScheme, themeId?: string): string {
  const resolvedMode = appearance.selectedSidebarIconMode()
  if (resolvedMode === 'rex-green' || resolvedMode === 'monochrome')
    return '#3b3e45'
  const palette = themeId ? appearance.paletteFor(scheme, themeId) : undefined
  if (palette && (palette.id === DEFAULT_LIGHT_ID || palette.id === DEFAULT_DARK_ID))
    return BRAND_TINT_HEX
  return stxSidebarIconTile(scheme, palette)
}

/**
 * Craft native desktop bridge.
 * Isolates all Craft shell, native menu, secondary window, appearance,
 * clipboard, deep-link, and cross-window sync calls outside `.stx` views.
 */
import { menu, nativeWindow, standardMenus } from '@stacksjs/desktop/browser'

export type AppearanceMode = 'auto' | 'light' | 'dark'

interface CraftShell {
  window?: { startDrag?: () => unknown, maximize?: () => unknown }
  app?: { quit?: () => unknown }
  shell?: { openExternal?: (url: string) => unknown }
  clipboard?: { writeText?: (text: string) => unknown }
}

function shell(): CraftShell | undefined {
  return (globalThis as { craft?: CraftShell }).craft
}

export async function openExternal(url: string): Promise<boolean> {
  let parsed: URL
  try {
    parsed = new URL(url)
  }
  catch {
    return false
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    return false
  const open = shell()?.shell?.openExternal
  if (typeof open === 'function')
    await open(parsed.href)
  else
    globalThis.open(parsed.href, '_blank', 'noopener,noreferrer')
  return true
}

export async function copyText(text: string): Promise<boolean> {
  if (!text)
    return false
  try {
    const craftWrite = shell()?.clipboard?.writeText
    if (typeof craftWrite === 'function') {
      await craftWrite(text)
      return true
    }
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(text)
      return true
    }
  }
  catch { /* ignore clipboard errors */ }
  return false
}

export function onDeepLink(listener: (url: string) => void): () => void {
  const handler = (event: Event): void => {
    const detail = (event as CustomEvent)?.detail
    const url = typeof detail === 'string' ? detail : (typeof detail?.url === 'string' ? detail.url : '')
    if (url)
      listener(url)
  }
  globalThis.addEventListener('craft:deep-link', handler)
  return () => globalThis.removeEventListener('craft:deep-link', handler)
}

export function dragWindowFrom(selector: string): void {
  const isHandle = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element))
      return false
    if (target.closest('button, a, input, select, textarea, [role="button"], [role="tab"]'))
      return false
    return Boolean(target.closest(selector))
  }
  globalThis.addEventListener('mousedown', (event) => {
    if ((event as MouseEvent).button === 0 && isHandle(event.target))
      void shell()?.window?.startDrag?.()
  })
  globalThis.addEventListener('dblclick', (event) => {
    if (isHandle(event.target))
      void shell()?.window?.maximize?.()
  })
}

export function readAppearance(storageKey = 'hq-desktop-appearance'): AppearanceMode {
  try {
    const saved = globalThis.localStorage?.getItem(storageKey)
    if (saved === 'light' || saved === 'dark' || saved === 'auto')
      return saved
    const legacy = globalThis.localStorage?.getItem('hq-desktop-theme')
    if (legacy === 'light' || legacy === 'dark')
      return legacy
  }
  catch { /* storage unavailable */ }
  return 'auto'
}

export function resolveTheme(mode: AppearanceMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark')
    return mode
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function applyAppearance(mode: AppearanceMode): 'light' | 'dark' {
  const resolved = resolveTheme(mode)
  try {
    const root = globalThis.document?.documentElement
    if (root) {
      root.classList.toggle('dark', resolved === 'dark')
      root.dataset.theme = resolved
    }
  }
  catch { /* ignore */ }
  void nativeWindow.setAppearance(mode === 'auto' ? 'system' : mode)
  return resolved
}

export function persistAppearance(mode: AppearanceMode, storageKey = 'hq-desktop-appearance'): 'light' | 'dark' {
  try {
    globalThis.localStorage?.setItem(storageKey, mode)
    if (mode === 'auto')
      globalThis.localStorage?.removeItem('hq-desktop-theme')
    else
      globalThis.localStorage?.setItem('hq-desktop-theme', mode)
  }
  catch { /* ignore */ }
  return applyAppearance(mode)
}

export function watchSystemAppearance(listener: () => void): () => void {
  const mq = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
  if (!mq)
    return () => {}
  const handler = (): void => listener()
  mq.addEventListener?.('change', handler)
  return () => mq.removeEventListener?.('change', handler)
}

export function initialTheme(storageKey = 'hq-desktop-theme'): 'light' | 'dark' {
  const mode = readAppearance()
  if (mode !== 'auto')
    return mode
  try {
    const saved = globalThis.localStorage?.getItem(storageKey)
    if (saved === 'light' || saved === 'dark')
      return saved
  }
  catch { /* storage unavailable */ }
  return resolveTheme('auto')
}

export function persistTheme(mode: 'light' | 'dark', storageKey = 'hq-desktop-theme'): void {
  persistAppearance(mode)
  try {
    globalThis.localStorage?.setItem(storageKey, mode)
  }
  catch { /* ignore */ }
}

export function readPref<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    if (raw == null)
      return fallback
    return JSON.parse(raw) as T
  }
  catch {
    return fallback
  }
}

export function writePref<T>(key: string, value: T): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value))
  }
  catch { /* ignore */ }
}

export function readQueryParam(name: string): string {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get(name) ?? ''
  }
  catch {
    return ''
  }
}

export interface SettingsSyncMessage {
  type: 'appearance' | 'workspace' | 'preferences' | 'reveal-pane'
  pane?: string
  appearance?: AppearanceMode
}

export function broadcastSettingsChange(channelName: string, message: SettingsSyncMessage): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(channelName)
      ch.postMessage(message)
      ch.close()
    }
  }
  catch { /* ignore */ }
  try {
    globalThis.localStorage?.setItem(`${channelName}:ping`, JSON.stringify({ ...message, at: Date.now() }))
  }
  catch { /* ignore */ }
}

export function onSettingsChange(channelName: string, listener: (message: SettingsSyncMessage) => void): () => void {
  const cleanups: Array<() => void> = []
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(channelName)
      ch.onmessage = (event) => {
        if (event.data && typeof event.data === 'object')
          listener(event.data as SettingsSyncMessage)
      }
      cleanups.push(() => ch.close())
    }
  }
  catch { /* ignore */ }

  const onStorage = (event: StorageEvent): void => {
    if (event.key !== `${channelName}:ping` || !event.newValue)
      return
    try {
      const parsed = JSON.parse(event.newValue) as SettingsSyncMessage
      if (parsed && typeof parsed === 'object')
        listener(parsed)
    }
    catch { /* ignore */ }
  }
  globalThis.addEventListener('storage', onStorage)
  cleanups.push(() => globalThis.removeEventListener('storage', onStorage))

  return () => {
    for (const stop of cleanups)
      stop()
  }
}

/**
 * Open (or focus) the Apple-native System Settings window (`Cmd+,`) for this HQ app.
 * Uses Craft's secondary native window with full-size content view, native macOS
 * sidebar vibrancy material, and shared persistent storage for cookies/preferences.
 */
export async function openSettingsWindow(appName: string, options: { pane?: string, channel?: string } = {}): Promise<{ name: string }> {
  const url = new URL('/settings', globalThis.location.href)
  if (options.pane)
    url.searchParams.set('pane', options.pane)

  const opened = await nativeWindow.open({
    name: 'settings',
    url: url.href,
    title: `${appName} Settings`,
    width: 740,
    height: 560,
    minWidth: 660,
    minHeight: 440,
    minimizable: false,
    titlebarHidden: true,
    webSidebarMaterial: true,
    webSidebarWidth: 226,
    chromeControls: false,
    persistentStorage: true,
  })

  if (options.pane && options.channel)
    broadcastSettingsChange(options.channel, { type: 'reveal-pane', pane: options.pane })

  return opened
}

export interface DesktopMenuOptions {
  appName: string
  sections?: Array<{ label: string, shortcut: string, onClick: () => void }>
  onSettings: () => void
  onRefresh?: () => void
  onFind?: () => void
  onCheckUpdates?: () => void
}

/**
 * Register the native macOS menu bar with `<AppName> -> Settings… (Cmd+,)` via Craft.
 */
export async function installDesktopMenus(options: DesktopMenuOptions): Promise<void> {
  try {
    const viewItems: Array<{ label?: string, shortcut?: string, role?: string, separator?: boolean, onClick?: () => void }> = []
    if (options.sections?.length) {
      for (const section of options.sections)
        viewItems.push({ label: section.label, shortcut: section.shortcut, onClick: section.onClick })
      viewItems.push({ separator: true })
    }
    if (options.onRefresh)
      viewItems.push({ label: 'Refresh', shortcut: 'cmd+r', onClick: options.onRefresh })
    if (options.onFind)
      viewItems.push({ label: 'Find…', shortcut: 'cmd+f', onClick: options.onFind })
    if (options.onCheckUpdates) {
      viewItems.push({ separator: true })
      viewItems.push({ label: 'Check for Updates…', onClick: options.onCheckUpdates })
    }
    viewItems.push({ separator: true })
    viewItems.push({ label: 'Enter Full Screen', role: 'fullscreen' })

    await menu.set({
      menus: [
        ...standardMenus.leading(options.appName, { settings: options.onSettings }),
        { label: 'View', items: viewItems },
        standardMenus.window(),
      ],
    })
  }
  catch { /* ignore outside Craft runtime */ }
}

export function modifierLabel(): string {
  const platform = globalThis.navigator?.platform ?? ''
  return /mac|iphone|ipad/i.test(platform) ? '\u2318' : 'Ctrl'
}

export function focusSelector(selector: string): void {
  try {
    const el = globalThis.document?.querySelector?.(selector)
    if (el && typeof (el as HTMLElement).focus === 'function')
      (el as HTMLElement).focus()
  }
  catch { /* ignore */ }
}

/** Finish an installed update by quitting so the launcher relaunches the swapped bundle. */
export async function restartToFinishUpdate(): Promise<boolean> {
  const quit = shell()?.app?.quit
  if (typeof quit !== 'function')
    return false
  await quit()
  return true
}

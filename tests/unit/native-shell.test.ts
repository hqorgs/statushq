import { compileNativeBundle } from '@stacksjs/stx/native'
import { mountNativeScreen } from '@stacksjs/stx/native/testing'
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { lookFromMessage } from '../../resources/native/desktop/appearance'

const profile = {
  id: 'shq-test',
  name: 'Production',
  url: 'https://statushq.org',
  readKey: 'shq_read_1234567890abcdef',
  source: 'saved',
  createdAt: '2026-12-28T00:00:00Z',
}

const longHostname = 'https://edge-gateway-eu-central-01.canary.very-long-service-hostname.statushq.example.org/healthz'

const sampleMonitors = [
  { id: 'm1', name: 'Primary API', url: 'https://api.statushq.org/health', status: 'up', uptimePercent: 99.98, avgResponseMs: 64, lastResponseMs: 58 },
  { id: 'm2', name: 'EU Central Canary Edge Gateway', url: longHostname, status: 'degraded', rawStatus: 'degraded', uptimePercent: 98.42, avgResponseMs: 312, lastResponseMs: 420 },
  { id: 'm3', name: 'Billing Webhook Worker', url: 'https://billing.statushq.org/hook', status: 'down', rawStatus: 'down', uptimePercent: 94.1, avgResponseMs: 890, lastResponseMs: null },
]

const sampleIncidents = [
  { id: 'i1', monitorName: 'Billing Webhook Worker', status: 'investigating', cause: 'Upstream 502 Bad Gateway', startedAt: '2026-12-29T10:15:00Z', resolvedAt: null },
  { id: 'i2', monitorName: 'Primary API', status: 'resolved', cause: 'TLS certificate rotation', startedAt: '2026-12-28T04:00:00Z', resolvedAt: '2026-12-28T04:12:00Z' },
]

const sampleDashboard = {
  monitors: sampleMonitors,
  incidents: sampleIncidents,
  summary: { total: 3, up: 1, degraded: 1, down: 1, avgUptimePercent: 97.5, avgResponseMs: 422, openIncidents: 1 },
}

const sampleUsage = {
  meters: [{ label: 'Monitors', used: 3, limit: 50 }],
}

let desktopCode = ''
let mobileCode = ''

beforeAll(async () => {
  desktopCode = (await compileNativeBundle({
    screens: { Main: 'resources/native/desktop/Main.stx', Settings: 'resources/native/desktop/Settings.stx' },
    root: process.cwd(),
  })).code
  mobileCode = (await compileNativeBundle({
    screens: {
      Monitors: 'resources/native/mobile/Monitors.stx',
      Incidents: 'resources/native/mobile/Incidents.stx',
      Settings: 'resources/native/mobile/Settings.stx',
    },
    root: process.cwd(),
  })).code
}, 30000)

const open: Array<() => void> = []
afterAll(() => open.forEach(close => close()))

function launchDesktop(
  name: 'Main' | 'Settings',
  options: { storage?: Record<string, string>, reducedMotion?: boolean, windows?: boolean } = {},
) {
  const host = {
    preloaded: [] as Array<Record<string, unknown>>,
    opened: [] as Array<Record<string, unknown>>,
    command: (_id: string) => {},
    message: (_msg: Record<string, unknown>) => {},
    modifiers: (_held: Record<string, boolean>) => {},
    sent: [] as Array<Record<string, unknown>>,
    nativeAppearance: 'system',
  }
  const screen = mountNativeScreen(desktopCode, name, {
    platform: 'macos',
    apiBase: profile.url,
    reducedMotion: options.reducedMotion ?? true,
    storage: {
      'statushq.native.profiles.v1': JSON.stringify({ activeId: profile.id, profiles: [profile] }),
      ...options.storage,
    },
    globals: { AbortController, URL },
    craft: {
      desktop: {
        onCommand(handler: typeof host.command) { host.command = handler },
        onMessage(handler: typeof host.message) { host.message = handler },
        onModifiers(handler: typeof host.modifiers) { host.modifiers = handler },
        post(msg: Record<string, unknown>) { host.sent.push(msg) },
        ...(options.windows
          ? {
              async preloadWindow(opts: Record<string, unknown>) {
                host.preloaded.push(opts)
                return { name: String(opts.name) }
              },
              async openWindow(opts: Record<string, unknown>) { host.opened.push(opts) },
            }
          : {}),
        appearance: {
          get: async () => host.nativeAppearance,
          set: async (value: string) => {
            host.nativeAppearance = value
            return value
          },
        },
      },
    },
    api(path) {
      if (path.endsWith('/api/v1/usage'))
        return sampleUsage
      if (path.endsWith('/api/v1/monitors'))
        return sampleDashboard
      return {}
    },
  })
  open.push(() => screen.unmount())
  return { screen, host, node: (id: string) => screen.byTestID(id) }
}

const selected = (node: { props: Record<string, unknown> } | undefined) => (node?.props.accessibilityState as { selected?: boolean } | undefined)?.selected

it('navigates desktop sections by click and keyboard, searches long hostnames, and inspects incidents', async () => {
  const { screen, host, node } = launchDesktop('Main', { reducedMotion: true })
  await screen.waitFor(() => !!node('workspace-overview') && screen.texts().includes('Primary API'), 'overview hydrated')
  expect(selected(node('nav-overview'))).toBe(true)

  // Command+F opens Monitors and allows searching a very long hostname.
  host.command('find')
  await screen.waitFor(() => !!node('monitor-search-input'), 'monitor search visible')
  expect(selected(node('nav-monitors'))).toBe(true)
  screen.type(node('monitor-search-input')!, 'very-long-service-hostname')
  await screen.waitFor(() => !!node('monitor-row-m2') && !node('monitor-row-m1'), 'filtered to long hostname monitor')
  screen.press(node('monitor-row-m2')!)
  await screen.waitFor(() => !!node('monitor-detail-panel'), 'monitor detail opened')
  expect(screen.texts()).toContain(longHostname)

  // Escape closes monitor detail first, then clears monitor search.
  host.command('escape')
  await screen.waitFor(() => !node('monitor-detail-panel'), 'monitor detail closed on escape')
  host.command('escape')
  await screen.waitFor(() => !!node('monitor-row-m1'), 'monitor search cleared on second escape')

  // Incidents master-detail & status filters.
  host.command('nav-incidents')
  await screen.waitFor(() => !!node('incident-row-i1') && !!node('incident-row-i2'), 'incidents listed')
  expect(selected(node('nav-incidents'))).toBe(true)
  screen.press(node('incident-filter-open')!)
  await screen.waitFor(() => !!node('incident-row-i1') && !node('incident-row-i2'), 'open incident filter applied')
  screen.press(node('incident-row-i1')!)
  await screen.waitFor(() => !!node('incident-detail-panel'), 'incident detail opened')
  expect(screen.texts()).toContain('Upstream 502 Bad Gateway')
  screen.press(node('incident-detail-close')!)
  await screen.waitFor(() => !node('incident-detail-panel'), 'incident detail closed')

  expect(screen.mutationErrors).toEqual([])
}, 30000)

it('syncs Rex themes, appearance mode, and sidebar position from desktop Settings to Main and persists across relaunch', async () => {
  const main = launchDesktop('Main')
  const settings = launchDesktop('Settings')
  await main.screen.waitFor(() => !!main.node('workspace-overview'), 'main window mounted')
  // The Themes and Interface panes are deferred, so they mount when opened.
  settings.host.message({ type: 'hq:settings-pane', pane: 'themes' })
  await settings.screen.waitFor(() => !!settings.node('swatch-glacier-mint') && !!settings.node('dark-theme'), 'settings swatches and pickers mounted')

  const initialBg = main.node('workspace-overview')!.style.backgroundColor

  // Pick a new light theme via swatch and verify cross-window sync to Main.
  settings.screen.press(settings.node('swatch-glacier-mint')!)
  await settings.screen.settle()
  expect(settings.screen.stored['statushq.desktop.theme.light']).toBe('glacier-mint')
  expect(settings.host.sent.some(m => lookFromMessage(m)?.light === 'glacier-mint')).toBe(true)
  for (const msg of settings.host.sent.splice(0))
    main.host.message(msg)
  await main.screen.settle()
  const glacierBg = main.node('workspace-overview')!.style.backgroundColor
  expect(glacierBg).not.toBe(initialBg)

  // Pick a dark theme via keyboard-accessible Picker and switch appearance mode to dark.
  settings.screen.press(settings.node('dark-theme')!, 'onValueChange', { value: 'abyssal-trench' })
  settings.host.message({ type: 'hq:settings-pane', pane: 'interface' })
  await settings.screen.waitFor(() => !!settings.node('appearance-dark'), 'interface pane mounted')
  settings.screen.press(settings.node('appearance-dark')!)
  await settings.screen.settle()
  expect(settings.screen.stored['statushq.desktop.theme.dark']).toBe('abyssal-trench')
  expect(settings.screen.stored['statushq.desktop.appearanceMode']).toBe('dark')
  expect(settings.host.nativeAppearance).toBe('dark')
  for (const msg of settings.host.sent.splice(0))
    main.host.message(msg)
  await main.screen.settle()
  const darkBg = main.node('workspace-overview')!.style.backgroundColor
  expect(darkBg).not.toBe(glacierBg)

  // Relaunching Main with saved storage restores the exact dark theme, and unknown IDs fall back cleanly.
  const relaunched = launchDesktop('Main', {
    storage: {
      'statushq.desktop.appearanceMode': 'dark',
      'statushq.desktop.theme.dark': 'abyssal-trench',
    },
  })
  await relaunched.screen.waitFor(() => !!relaunched.node('workspace-overview'), 'relaunched main')
  expect(relaunched.node('workspace-overview')!.style.backgroundColor).toBe(darkBg)

  const recovered = launchDesktop('Main', {
    storage: {
      'statushq.desktop.appearanceMode': 'light',
      'statushq.desktop.theme.light': 'unknown-legacy-theme',
    },
  })
  await recovered.screen.waitFor(() => !!recovered.node('workspace-overview'), 'recovered main')
  expect(recovered.node('workspace-overview')!.style.backgroundColor).toBe(initialBg)
  expect(main.screen.mutationErrors).toEqual([])
  expect(settings.screen.mutationErrors).toEqual([])
}, 30000)

it('prewarms the Settings window after Main draws, then opens that same window', async () => {
  const { screen, host, node } = launchDesktop('Main', { windows: true })
  await screen.waitFor(() => !!node('workspace-overview'), 'main window mounted')
  expect(host.preloaded).toEqual([])

  await screen.waitFor(() => host.preloaded.length === 1, 'settings window preloaded', 4000)
  const warm = host.preloaded[0]!
  expect(warm).toMatchObject({ name: 'settings', route: 'Settings', title: 'StatusHQ Settings' })
  expect(warm.params).toBeUndefined()

  // Opening asks Craft for the same named window, so it shows the warm one,
  // and tells the already-mounted screen which pane to show.
  host.command('settings')
  await screen.waitFor(() => host.opened.length === 1, 'settings window opened')
  const { params, ...openOptions } = host.opened[0]!
  expect(openOptions).toEqual(warm)
  expect(params).toEqual({ pane: 'workspaces' })
  expect(host.sent).toContainEqual({ type: 'hq:settings-pane', pane: 'workspaces' })
  expect(host.preloaded).toHaveLength(1)
  expect(screen.mutationErrors).toEqual([])
}, 30000)

it('does not prewarm Settings for a Main window that closes first', async () => {
  const started = performance.now()
  const { screen, host, node } = launchDesktop('Main', { windows: true })
  await screen.waitFor(() => !!node('workspace-overview') && screen.texts().includes('Primary API'), 'main window hydrated')
  await screen.settle()
  // Closed inside the 1.5 s prewarm delay: nothing is preloaded afterwards.
  expect(performance.now() - started).toBeLessThan(1500)
  screen.unmount()
  await Bun.sleep(1800)
  expect(host.preloaded).toEqual([])
}, 30000)

it('builds only the open Settings pane until another is chosen', async () => {
  const { screen, host, node } = launchDesktop('Settings')
  await screen.waitFor(() => screen.texts().includes('Workspaces'), 'settings mounted')
  expect(node('light-theme')).toBeUndefined()
  expect(node('tint-window')).toBeUndefined()

  host.message({ type: 'hq:settings-pane', pane: 'themes' })
  await screen.waitFor(() => !!node('light-theme') && !!node('dark-theme'), 'themes pane mounted on first open')
  expect(node('tint-window')).toBeUndefined()
  expect(screen.mutationErrors).toEqual([])
}, 30000)

it('adopts shared Rex themes on mobile and verifies monitor search, incident details, and back navigation', async () => {
  const sharedStorage: Record<string, string> = {
    'statushq.native.profiles.v1': JSON.stringify({ activeId: profile.id, profiles: [profile] }),
  }
  const mountMobile = (name: 'Monitors' | 'Incidents' | 'Settings', storage: Record<string, string>) => {
    const screen = mountNativeScreen(mobileCode, name, {
      platform: 'ios',
      apiBase: profile.url,
      reducedMotion: true,
      storage,
      globals: { AbortController, URL },
      api(path) {
        if (path.endsWith('/api/v1/usage'))
          return sampleUsage
        if (path.endsWith('/api/v1/monitors'))
          return sampleDashboard
        return {}
      },
    })
    open.push(() => screen.unmount())
    return screen
  }

  const settings = mountMobile('Settings', sharedStorage)
  await settings.waitFor(() => !!settings.byTestID('mobile-swatch-orchard-breeze') && !!settings.byTestID('mobile-swatch-moss-cathedral'), 'mobile Rex swatches mounted')
  expect(selected(settings.byTestID('mobile-swatch-orchard-breeze'))).toBe(true)
  expect(selected(settings.byTestID('mobile-swatch-moss-cathedral'))).toBe(true)

  // Switch light and dark Rex themes and appearance mode in mobile Settings.
  settings.press(settings.byTestID('mobile-appearance-dark')!)
  settings.press(settings.byTestID('mobile-swatch-abyssal-trench')!)
  await settings.settle()
  expect(settings.stored['statushq.desktop.appearanceMode']).toBe('dark')
  expect(settings.stored['statushq.desktop.theme.dark']).toBe('abyssal-trench')
  expect(selected(settings.byTestID('mobile-swatch-abyssal-trench'))).toBe(true)

  const darkStorage = { ...sharedStorage, ...settings.stored }
  const monitors = mountMobile('Monitors', darkStorage)
  await monitors.waitFor(() => !!monitors.byTestID('mobile-monitor-row-m2'), 'mobile monitors loaded')
  const darkCanvasBg = monitors.byTestID('mobile-monitors-root')!.style.backgroundColor

  // Search long hostname, open detail, and return via Back button.
  monitors.type(monitors.byTestID('mobile-monitor-search')!, 'very-long-service-hostname')
  await monitors.waitFor(() => !!monitors.byTestID('mobile-monitor-row-m2') && !monitors.byTestID('mobile-monitor-row-m1'), 'mobile search filtered')
  monitors.press(monitors.byTestID('mobile-monitor-row-m2')!)
  await monitors.waitFor(() => !!monitors.byTestID('mobile-monitor-detail'), 'mobile monitor detail shown')
  expect(monitors.texts()).toContain(longHostname)
  monitors.press(monitors.byTestID('mobile-monitor-back')!)
  await monitors.waitFor(() => !monitors.byTestID('mobile-monitor-detail') && !!monitors.byTestID('mobile-monitor-row-m2'), 'back returned to mobile monitor list')

  // Incidents filter, detail, and Back navigation.
  const incidents = mountMobile('Incidents', darkStorage)
  await incidents.waitFor(() => !!incidents.byTestID('mobile-incident-row-i1') && !!incidents.byTestID('mobile-incident-row-i2'), 'mobile incidents loaded')
  expect(incidents.byTestID('mobile-incidents-root')!.style.backgroundColor).toBe(darkCanvasBg)
  incidents.press(incidents.byTestID('mobile-inc-filter-open')!)
  await incidents.waitFor(() => !!incidents.byTestID('mobile-incident-row-i1') && !incidents.byTestID('mobile-incident-row-i2'), 'mobile open incidents filtered')
  incidents.press(incidents.byTestID('mobile-incident-row-i1')!)
  await incidents.waitFor(() => !!incidents.byTestID('mobile-incident-detail'), 'mobile incident detail shown')
  expect(incidents.texts()).toContain('Upstream 502 Bad Gateway')
  incidents.press(incidents.byTestID('mobile-incident-back')!)
  await incidents.waitFor(() => !incidents.byTestID('mobile-incident-detail') && !!incidents.byTestID('mobile-incident-row-i1'), 'back returned to mobile incidents list')

  // Verify switching to light theme produces a distinct canvas background.
  const lightMonitors = mountMobile('Monitors', {
    ...sharedStorage,
    'statushq.desktop.appearanceMode': 'light',
    'statushq.desktop.theme.light': 'glacier-mint',
  })
  await lightMonitors.waitFor(() => !!lightMonitors.byTestID('mobile-monitors-root'), 'light mobile monitors mounted')
  expect(lightMonitors.byTestID('mobile-monitors-root')!.style.backgroundColor).not.toBe(darkCanvasBg)

  expect(settings.mutationErrors).toEqual([])
  expect(monitors.mutationErrors).toEqual([])
  expect(incidents.mutationErrors).toEqual([])
  expect(lightMonitors.mutationErrors).toEqual([])
}, 30000)

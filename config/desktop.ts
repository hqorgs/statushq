import type { DesktopConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env

const config: DesktopConfig = {
  macos: {
    appName: 'StatusHQ',
    bundleId: 'org.statushq.app',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    version: envVars.MACOS_APP_VERSION || '1.0.0',
    buildNumber: envVars.APPLE_BUILD_NUMBER || '4',
    minimumSystemVersion: '13.0',
    category: 'public.app-category.developer-tools',
    url: envVars.STATUSHQ_URL || 'https://statushq.org',
    nativeScreens: ['Main', 'Settings'],
    nativeScreensDir: 'resources/native/desktop',
    initialScreen: 'Main',
    ...(envVars.DESKTOP_DISTRIBUTION === 'app-store' || envVars.MACOS_NATIVE_AGENT === '0'
      ? {}
      : {
          agent: {
            entry: 'app/Desktop/NativeAgent.ts',
            appRoutes: false,
            port: 47905,
          },
        }),
    urlSchemes: ['statushq'],
    updates: {
      feedUrl: 'https://statushq.org/api/updates',
      publicKeys: {
        main: 'ed25519-public:MCowBQYDK2VwAyEA6xdCbPmPCuEMJ3J76t_T53REpevj0XXmIGH1BSsJ1MI',
      },
      channel: 'stable',
      disk: 'local',
      checkEveryHours: 12,
    },
    window: { width: 1220, height: 780, minWidth: 920, minHeight: 580, titlebarStyle: 'transparent', trafficLights: [16, 16] },
    icon: 'resources/desktop/icon.png',
    assets: { sidebar: 'resources/desktop/sidebar', 'launch-lockup.png': 'resources/desktop/launch-lockup.png' },
    sandbox: true,
    privacy: {
      tracking: false,
      collectedDataTypes: [],
      accessedApiTypes: [
        {
          type: 'NSPrivacyAccessedAPICategoryUserDefaults',
          reasons: ['CA92.1'],
        },
      ],
    },
  },
  webview: {
    appName: 'StatusHQ',
    appId: 'org.statushq.desktop',
    version: '1.0.0',
    description: 'Native uptime monitoring, latency telemetry, and incident response dashboard for StatusHQ.',
    homepage: 'https://statushq.org',
    icon: 'resources/desktop/icon.png',
    window: {
      title: 'StatusHQ',
      width: 1280,
      height: 820,
      titlebarHidden: true,
      arguments: [
        '--frame-autosave', 'statushq-main',
        '--persistent-storage',
        '--no-web-chrome-controls',
        '--web-sidebar-material',
        '--web-sidebar-width', '224',
      ],
    },
    agent: {
      entry: 'app/Desktop/Agent.ts',
      views: 'resources/desktop',
    },
    urlSchemes: ['statushq'],
    updates: {
      feedUrl: 'https://statushq.org/api/updates',
      publicKeys: {
        main: 'ed25519-public:MCowBQYDK2VwAyEA6xdCbPmPCuEMJ3J76t_T53REpevj0XXmIGH1BSsJ1MI',
      },
      channel: 'stable',
      disk: 'local',
      checkEveryHours: 12,
    },
    macos: {
      bundleId: 'org.statushq.desktop',
      minimumSystemVersion: '15.0',
      category: 'public.app-category.developer-tools',
    },
    linux: {
      categories: ['Development', 'Network'],
    },
  },
}

export default config

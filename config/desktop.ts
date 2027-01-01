import type { DesktopConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env

/**
 * Only what Stacks cannot infer. The bundle IDs (org.statushq.app and
 * org.statushq.desktop), the update feed, URL scheme, icon, screens, assets,
 * privacy manifest and transparent titlebar all follow from `url`, `appName`
 * and the files under resources/.
 */
const config: DesktopConfig = {
  appName: 'StatusHQ',
  category: 'public.app-category.developer-tools',
  url: envVars.STATUSHQ_URL || 'https://statushq.org',
  updates: {
    publicKeys: {
      main: 'ed25519-public:MCowBQYDK2VwAyEA6xdCbPmPCuEMJ3J76t_T53REpevj0XXmIGH1BSsJ1MI',
    },
    channel: 'stable',
    disk: 'local',
    checkEveryHours: 12,
  },
  macos: {
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    buildNumber: envVars.APPLE_BUILD_NUMBER || '4',
    ...(envVars.DESKTOP_DISTRIBUTION === 'app-store' || envVars.MACOS_NATIVE_AGENT === '0'
      ? {}
      : { agent: { entry: 'app/Desktop/NativeAgent.ts', appRoutes: false, port: 47905 } }),
    window: { width: 1220, height: 780, minWidth: 920, minHeight: 580, trafficLights: [16, 16] },
  },
  webview: {
    version: '1.0.0',
    description: 'Native uptime monitoring, latency telemetry, and incident response dashboard for StatusHQ.',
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
    macos: { minimumSystemVersion: '15.0' },
    linux: { categories: ['Development', 'Network'] },
  },
}

export default config

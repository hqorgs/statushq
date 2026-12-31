import type { MobileConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env
const mobileUrl = (envVars.MOBILE_URL || '').trim() || 'https://statushq.org'

const nativeScreens = {
  '/': 'Monitors',
  '/incidents': 'Incidents',
  '/settings': 'Settings',
} as const

const tabs = [
  { id: '/', title: 'Monitors', symbol: 'waveform.path.ecg' },
  { id: '/incidents', title: 'Incidents', symbol: 'exclamationmark.triangle.fill' },
  { id: '/settings', title: 'Settings', symbol: 'gearshape.fill' },
]

// The system launches on the same backdrop as the native wordmark.
const launchSplash = {
  logo: 'resources/desktop/launch-logo.png',
  accent: '#2563eb',
  size: 82,
  shape: 'none',
} as const

export default {
  ios: {
    appName: 'StatusHQ',
    bundleId: envVars.IOS_BUNDLE_ID || 'org.statushq.app',
    version: envVars.IOS_APP_VERSION || '1.0.0',
    buildNumber: envVars.IOS_BUILD_NUMBER || '2',
    deploymentTarget: '16.0',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    testFlightGroups: ['Team'],
    renderer: 'native',
    nativeScreensDir: 'resources/native/mobile',
    nativeScreens,
    tabs,
    url: mobileUrl,
    appearance: 'system',
    darkMode: true,
    backgroundColor: '#f6faff',
    backgroundColorDark: '#0b182c',
    tintColor: '#10b981',
    appIcon: 'resources/desktop/icon-phone.png',
    splash: launchSplash,
    orientations: ['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right'],
    urlSchemes: ['statushq'],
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
    capabilities: {
      haptics: true,
      share: true,
      secureStorage: true,
      clipboard: true,
      deepLinks: true,
    },
  },
  android: {
    appName: 'StatusHQ',
    packageName: envVars.ANDROID_PACKAGE_NAME || 'org.statushq.app',
    version: envVars.ANDROID_APP_VERSION || '1.0.0',
    versionCode: Number(envVars.ANDROID_VERSION_CODE || '2') || 2,
    minSdk: 26,
    targetSdk: 35,
    renderer: 'native',
    nativeScreensDir: 'resources/native/mobile',
    nativeScreens,
    tabs,
    url: mobileUrl,
    appearance: 'system',
    darkMode: true,
    backgroundColor: '#f6faff',
    backgroundColorDark: '#0b182c',
    appIcon: 'resources/desktop/icon-phone.png',
    splash: launchSplash,
    urlSchemes: ['statushq'],
    capabilities: {
      haptics: true,
      share: true,
      secureStorage: true,
      clipboard: true,
      deepLinks: true,
    },
  },
} satisfies MobileConfig

import type { MobileConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env

/**
 * Only what Stacks cannot infer. Both platforms share everything below; the
 * bundle and package IDs, URL scheme, screens directory, phone icon, privacy
 * manifest and SDK floors come from the framework defaults.
 */
export default {
  appName: 'StatusHQ',
  url: (envVars.MOBILE_URL || '').trim() || 'https://statushq.org',
  nativeScreens: {
    '/': 'Monitors',
    '/incidents': 'Incidents',
    '/settings': 'Settings',
  },
  tabs: [
    { id: '/', title: 'Monitors', symbol: 'waveform.path.ecg' },
    { id: '/incidents', title: 'Incidents', symbol: 'exclamationmark.triangle.fill' },
    { id: '/settings', title: 'Settings', symbol: 'gearshape.fill' },
  ],
  backgroundColor: '#f6faff',
  backgroundColorDark: '#0b182c',
  // The system launches on the same backdrop as the native wordmark.
  splash: { logo: 'resources/desktop/launch-logo.png', accent: '#2563eb', size: 82, shape: 'none' },
  capabilities: { haptics: true, share: true, secureStorage: true, clipboard: true, deepLinks: true },
  ios: {
    version: envVars.IOS_APP_VERSION || '1.0.0',
    buildNumber: envVars.IOS_BUILD_NUMBER || '2',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    testFlightGroups: ['Team'],
    tintColor: '#10b981',
  },
  android: {
    version: envVars.ANDROID_APP_VERSION || '1.0.0',
    versionCode: Number(envVars.ANDROID_VERSION_CODE || '2') || 2,
  },
} satisfies MobileConfig

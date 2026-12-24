import type { ServerConfig } from '@stacksjs/types'
import process from 'node:process'
import { managedStatusHosts, managedStatusPath } from '../app/Support/managedStatusHosts'

const isProd = ['prod', 'production'].includes((process.env.APP_ENV || '').toLowerCase())

export default {
  // Keep operator paths closed during activation, retirement and missing page configuration.
  domains: !isProd
    ? {}
    : Object.fromEntries(managedStatusHosts.map(managed => [managed.hostname, {
        to: managedStatusPath(managed),
        only: [
          managedStatusPath(managed),
          `${managedStatusPath(managed)}/incidents/*`,
          '/fonts/inter-latin.woff2',
          '/fonts/space-grotesk-latin.woff2',
          '/fonts/jetbrains-mono-latin.woff2',
          '/favicon.*',
          '/favicon-32.*',
          '/apple-touch-icon.*',
          '/_stx/css.*',
          '/_stx/modules.*',
          '/_stx/router.*',
        ],
      }])),
} satisfies ServerConfig

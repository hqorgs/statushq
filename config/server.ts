import type { ServerConfig } from '@stacksjs/types'
import process from 'node:process'
import { hqSupportStatusHostname, hqSupportStatusPath } from '../app/Support/hqSupportStatusHost'

const isProd = ['prod', 'production'].includes((process.env.APP_ENV || '').toLowerCase())

export default {
  // Keep operator paths closed during activation, retirement and missing page configuration.
  domains: !isProd ? {} : {
    [hqSupportStatusHostname]: {
      to: hqSupportStatusPath,
      only: [
        hqSupportStatusPath,
        `${hqSupportStatusPath}/incidents/*`,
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
    },
  },
} satisfies ServerConfig

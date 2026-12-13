import type { ServerConfig } from '@stacksjs/types'
import process from 'node:process'
import { hqSupportStatusHostname, hqSupportStatusPageId, hqSupportStatusPath } from '../app/Support/hqSupportStatusHost'

const isProd = ['prod', 'production'].includes((process.env.APP_ENV || '').toLowerCase())

export default {
  domains: !isProd || hqSupportStatusPageId() === undefined ? {} : {
    [hqSupportStatusHostname]: {
      to: hqSupportStatusPath,
      only: [
        hqSupportStatusPath,
        `${hqSupportStatusPath}/incidents/*`,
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

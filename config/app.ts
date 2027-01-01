import type { AppConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

/**
 * Only what differs from the Stacks defaults. `env`, `key`, the maintenance
 * and coming-soon switches, locales and `docMode` come from the framework and
 * the APP_* environment variables.
 */
export default {
  name: env.APP_NAME ?? 'StatusHQ',
  description: 'StatusHQ is an open, self-hostable monitoring platform for uptime, SSL, DNS, cron, and status pages.',
  url: env.APP_URL ?? 'status.localhost',
  debug: env.DEBUG ?? false,
  timezone: 'America/Los_Angeles',
  cipher: 'aes-256-cbc',
} satisfies AppConfig

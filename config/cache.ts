import type { CacheConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

/**
 * **Cache Configuration**
 *
 * This configuration defines all of your cache options. Stacks cache is
 * powered by ts-cache, providing high-performance caching with support
 * for memory and Redis drivers.
 */
export default {
  /**
   * The cache driver to use ('memory' or 'redis')
   */
  driver: (process.env.CACHE_DRIVER || 'memory') as 'memory' | 'redis',

  /**
   * Key prefix for cache namespacing
   */
  prefix: process.env.CACHE_PREFIX || 'statushq',

  /**
   * Default TTL in seconds (0 = no expiration)
   */
  ttl: 3600,

  /**
   * Maximum number of keys (-1 = unlimited)
   */
  maxKeys: 2000,

  /**
   * Clone values on get/set (disable for better performance with immutable data)
   */
  useClones: false,

  drivers: {
    /**
     * Memory driver configuration
     */
    memory: {
      maxKeys: 2000,
      checkPeriod: 120,
      deleteOnExpire: true,
    },

    /**
     * Redis driver configuration
     */
    redis: {
      host: String(env.REDIS_HOST || '127.0.0.1'),
      port: Number(env.REDIS_PORT || 6379),
      username: String(process.env.REDIS_USERNAME || ''),
      password: String(env.REDIS_PASSWORD || ''),
      database: Number(env.REDIS_DB || 0),
      tls: process.env.REDIS_TLS === 'true',
    },
  },
} satisfies CacheConfig

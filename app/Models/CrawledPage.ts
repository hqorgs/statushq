import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation'
import { crawledPageOwnership } from '../lib/modelOwnership'

export default defineModel({
  name: 'CrawledPage',
  table: 'crawled_pages',
  primaryKey: 'id',
  autoIncrement: true,

  ownership: crawledPageOwnership(),

  traits: {
    useUuid: true,
    useTimestamps: true,
    useSeeder: {
      count: 30,
    },
    useApi: {
      uri: 'crawled-pages',
      // Auto-CRUD reads are public by default (auto-crud.ts resolveApiMiddleware);
      // this tenant data must never be world-readable, so require auth on every route.
      middleware: ['auth'],
      routes: ['index', 'show'],
    },
  },

  belongsTo: ['Crawl'],

  indexes: [
    { name: 'idx_crawled_pages_crawl_id', columns: ['crawl_id'] },
    { name: 'idx_crawled_pages_created_at', columns: ['created_at'] },
  ],

  attributes: {
    url: {
      order: 1,
      fillable: true,
      required: true,
      validation: {
        rule: schema.string().required().max(2048),
      },
      factory: faker => faker.internet.url(),
    },

    statusCode: {
      order: 2,
      fillable: true,
      validation: {
        rule: schema.number().min(0).max(599),
      },
      factory: faker => faker.helpers.arrayElement([200, 200, 200, 301, 404, 500]),
    },

    foundOnUrl: {
      order: 3,
      fillable: true,
      validation: {
        rule: schema.string().max(2048),
      },
      factory: faker => faker.internet.url(),
    },

    isMixedContent: {
      order: 4,
      fillable: true,
      default: false,
      validation: {
        rule: schema.boolean(),
      },
      factory: () => false,
    },

    isBrokenLink: {
      order: 5,
      fillable: true,
      default: false,
      validation: {
        rule: schema.boolean(),
      },
      factory: () => false,
    },
  },
} as const)

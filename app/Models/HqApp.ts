import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation'

/**
 * App connected via `buddy hq:connect statushq` with its issued ingest/read keys
 * and linked route-check monitor.
 */
export default defineModel({
  name: 'HqApp',
  table: 'hq_apps',
  primaryKey: 'id',
  autoIncrement: true,

  traits: {
    useTimestamps: true,
  },

  indexes: [
    { name: 'hq_apps_ingest_key_hash_unique', columns: ['ingest_key_hash'], unique: true },
    { name: 'hq_apps_read_key_hash_unique', columns: ['read_key_hash'], unique: true },
    { name: 'hq_apps_team_id_index', columns: ['team_id'] },
  ],

  attributes: {
    teamId: { required: true, fillable: true, validation: { rule: schema.number().integer() } },
    name: { required: true, fillable: true, validation: { rule: schema.string().max(255) } },
    ingestKey: { required: true, hidden: true, fillable: true, validation: { rule: schema.string() } },
    ingestKeyHash: { required: true, unique: true, fillable: true, validation: { rule: schema.string().max(128) } },
    readKey: { required: true, hidden: true, fillable: true, validation: { rule: schema.string() } },
    readKeyHash: { required: true, unique: true, fillable: true, validation: { rule: schema.string().max(128) } },
    monitorId: { required: false, nullable: true, fillable: true, validation: { rule: schema.number().integer().optional() } },
    routesSyncedAt: { required: false, nullable: true, fillable: true, validation: { rule: schema.string().optional() } },
  },
} as const)

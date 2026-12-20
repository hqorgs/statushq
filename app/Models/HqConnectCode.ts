import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation'

/**
 * Pending and approved `buddy hq:connect statushq` handshake attempts for `@stacksjs/hq/service`.
 */
export default defineModel({
  name: 'HqConnectCode',
  table: 'hq_connect_codes',
  primaryKey: 'id',
  autoIncrement: true,

  traits: {
    useTimestamps: false,
  },

  indexes: [
    { name: 'hq_connect_codes_code_hash_unique', columns: ['code_hash'], unique: true },
    { name: 'hq_connect_codes_expires_at', columns: ['expires_at'] },
  ],

  attributes: {
    codeHash: { required: true, unique: true, fillable: true, validation: { rule: schema.string().max(64) } },
    app: { required: true, fillable: true, validation: { rule: schema.string().max(64) } },
    status: { required: true, fillable: true, validation: { rule: schema.string().max(16) } },
    sealedGrant: { required: false, nullable: true, fillable: true, validation: { rule: schema.string().optional() } },
    claim: { required: false, nullable: true, fillable: true, validation: { rule: schema.string().max(36).optional() } },
    failedAttempts: { required: true, fillable: true, default: 0, validation: { rule: schema.number().integer() } },
    expiresAt: { required: true, fillable: true, validation: { rule: schema.number().integer() } },
  },
} as const)

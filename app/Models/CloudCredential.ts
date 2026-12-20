import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation'

/**
 * Encrypted cloud-provider credentials per team and provider (e.g. AWS EC2
 * metrics-agent provisioning via Instance Connect).
 */
export default defineModel({
  name: 'CloudCredential',
  table: 'cloud_credentials',
  primaryKey: 'id',
  autoIncrement: true,

  traits: {
    useUuid: true,
    useTimestamps: true,
  },

  indexes: [
    { name: 'cloud_credentials_team_provider_unique', columns: ['team_id', 'provider'], unique: true },
  ],

  attributes: {
    teamId: { required: true, fillable: true, validation: { rule: schema.number().integer() } },
    provider: { required: true, fillable: true, default: 'aws', validation: { rule: schema.string().max(32) } },
    accessKeyId: { required: false, nullable: true, fillable: true, validation: { rule: schema.string().max(255).optional() } },
    secretAccessKeyEncrypted: { required: false, nullable: true, hidden: true, fillable: true, validation: { rule: schema.string().optional() } },
    region: { required: true, fillable: true, default: 'us-east-1', validation: { rule: schema.string().max(64) } },
  },
} as const)

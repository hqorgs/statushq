import type { RequestInstance } from '@stacksjs/types'
import { Action } from '@stacksjs/actions'
import { randomUUIDv7 } from 'bun'
import { db } from '@stacksjs/database'
import { encryptSecret } from '../../Support/cloudCrypto'
import { requireTeamRole } from '../../lib/teamGuard'

export default new Action({
  name: 'SaveAwsCredentialsAction',
  description: 'Save AWS credentials for platform automation',
  method: 'POST',

  async handle(request: RequestInstance) {
    const actor = await requireTeamRole(request, ['owner', 'admin'], 'Only team owners and admins can configure AWS credentials')
    if (actor instanceof Response)
      return actor.status === 401
        ? new Response(null, { status: 302, headers: { Location: '/login' } })
        : actor
    const teamId = actor.teamId

    const accessKeyId = String(request.get('access_key_id') ?? '').trim()
    const secret = String(request.get('secret_access_key') ?? '').trim()
    const region = String(request.get('region') ?? '').trim() || 'us-east-1'

    const back = (q: string) => new Response(null, { status: 302, headers: { Location: `/dashboard/settings/cloud${q}` } })

    if (!accessKeyId)
      return back('?error=access_key_required')

    const existing = await db.selectFrom('cloud_credentials')
      .where('team_id', '=', teamId).where('provider', '=', 'aws').selectAll().execute()
    const current = existing[0]

    // Blank secret on an existing row => keep the stored secret.
    if (!secret && !current)
      return back('?error=secret_required')

    const now = new Date().toISOString()
    if (current) {
      const patch: Record<string, unknown> = { access_key_id: accessKeyId, region, updated_at: now }
      if (secret)
        patch.secret_access_key_encrypted = encryptSecret(secret)
      await db.updateTable('cloud_credentials').set(patch).where('id', '=', current.id).execute()
    }
    else {
      await db.insertInto('cloud_credentials').values({
        team_id: teamId,
        provider: 'aws',
        access_key_id: accessKeyId,
        secret_access_key_encrypted: encryptSecret(secret),
        region,
        created_at: now,
        updated_at: now,
        uuid: randomUUIDv7(),
      }).execute()
    }

    return back('?saved=1')
  },
})

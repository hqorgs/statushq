import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Auth } from '@stacksjs/auth'
import { awaitConfig } from '@stacksjs/config'
import { db } from '@stacksjs/database'
import { makeHash } from '@stacksjs/security'
import CancelSubscriptionAction from '../../app/Actions/Billing/CancelSubscriptionAction'
import CreateCheckoutSessionAction from '../../app/Actions/Billing/CreateCheckoutSessionAction'
import SaveAwsCredentialsAction from '../../app/Actions/Cloud/SaveAwsCredentialsAction'
import CreateStatusReportUpdateAction from '../../app/Actions/StatusPages/CreateStatusReportUpdateAction'
import AcceptInviteFormAction from '../../app/Actions/Teams/AcceptInviteFormAction'
import AcceptTeamInviteAction from '../../app/Actions/Teams/AcceptTeamInviteAction'
import DashboardInviteTeamMemberAction from '../../app/Actions/Teams/DashboardInviteTeamMemberAction'
import DashboardRemoveTeamMemberAction from '../../app/Actions/Teams/DashboardRemoveTeamMemberAction'
import DashboardUpdateTeamMemberRoleAction from '../../app/Actions/Teams/DashboardUpdateTeamMemberRoleAction'
import InviteTeamMemberAction from '../../app/Actions/Teams/InviteTeamMemberAction'
import SwitchTeamAction from '../../app/Actions/Teams/SwitchTeamAction'
import StatusReport from '../../app/Models/StatusReport'
import TeamMember from '../../app/Models/TeamMember'

const SEED = 91801

function fakeRequest(fields: Record<string, string | undefined>, token?: string) {
  return {
    get: (k: string) => fields[k],
    bearerToken: () => token,
    cookies: { get: () => undefined },
    headers: new Headers(),
  } as any
}

describe('security RBAC, invite takeover, 2FA bypass, and IDOR hardening', () => {
  let teamId: number
  let otherTeamId: number
  let ownerId: number
  let adminId: number
  let memberId: number
  let outsiderId: number
  let ownerMemberRowId: number
  let memberRowId: number
  let ownerToken: string
  let adminToken: string
  let memberToken: string
  let outsiderToken: string
  let otherReportId: number

  beforeAll(async () => {
    await awaitConfig()

    await db.insertInto('teams').values({ name: `RBAC Team ${SEED}` }).execute()
    teamId = Number((await db.selectFrom('teams').where('name', '=', `RBAC Team ${SEED}`).select(['id']).executeTakeFirst())!.id)

    await db.insertInto('teams').values({ name: `RBAC Other ${SEED}` }).execute()
    otherTeamId = Number((await db.selectFrom('teams').where('name', '=', `RBAC Other ${SEED}`).select(['id']).executeTakeFirst())!.id)

    const pwHash = await makeHash('StrongPass123!')
    const mkUser = async (name: string, email: string, twoFactor = false) => {
      await db.insertInto('users').values({
        name,
        email,
        password: pwHash,
        ...(twoFactor ? { two_factor_enabled: 1 } : {}),
      } as never).execute()
      return Number((await db.selectFrom('users').where('email', '=', email).select(['id']).executeTakeFirst())!.id)
    }

    ownerId = await mkUser('RBAC Owner', `rbac-owner-${SEED}@example.com`)
    adminId = await mkUser('RBAC Admin', `rbac-admin-${SEED}@example.com`)
    memberId = await mkUser('RBAC Member', `rbac-member-${SEED}@example.com`)
    outsiderId = await mkUser('RBAC Outsider', `rbac-outsider-${SEED}@example.com`, true)

    await db.insertInto('team_members').values({ team_id: teamId, user_id: ownerId, role: 'owner', status: 'active', invited_email: `rbac-owner-${SEED}@example.com` }).execute()
    ownerMemberRowId = Number((await db.selectFrom('team_members').where('user_id', '=', ownerId).select(['id']).executeTakeFirst())!.id)

    await db.insertInto('team_members').values({ team_id: teamId, user_id: adminId, role: 'admin', status: 'active', invited_email: `rbac-admin-${SEED}@example.com` }).execute()

    await db.insertInto('team_members').values({ team_id: teamId, user_id: memberId, role: 'member', status: 'active', invited_email: `rbac-member-${SEED}@example.com` }).execute()
    memberRowId = Number((await db.selectFrom('team_members').where('user_id', '=', memberId).select(['id']).executeTakeFirst())!.id)

    await db.insertInto('team_members').values({ team_id: otherTeamId, user_id: outsiderId, role: 'owner', status: 'active', invited_email: `rbac-outsider-${SEED}@example.com` }).execute()

    ownerToken = String((await Auth.loginUsingId(ownerId, { withRefreshToken: false }))!.token)
    adminToken = String((await Auth.loginUsingId(adminId, { withRefreshToken: false }))!.token)
    memberToken = String((await Auth.loginUsingId(memberId, { withRefreshToken: false }))!.token)
    outsiderToken = String((await Auth.loginUsingId(outsiderId, { withRefreshToken: false }))!.token)

    const report = await StatusReport.create({
      teamId: otherTeamId,
      title: `Outsider Report ${SEED}`,
      status: 'investigating',
      startedAt: new Date().toISOString(),
    })
    otherReportId = report.id
  })

  afterAll(async () => {
    await db.deleteFrom('status_report_updates').where('status_report_id', '=', otherReportId).execute()
    await db.deleteFrom('status_reports').where('id', '=', otherReportId).execute()
    for (const uid of [ownerId, adminId, memberId, outsiderId]) {
      await db.deleteFrom('oauth_access_tokens').where('user_id', '=', uid).execute()
    }
    for (const tid of [teamId, otherTeamId]) {
      await db.deleteFrom('team_members').where('team_id', '=', tid).execute()
      await db.deleteFrom('teams').where('id', '=', tid).execute()
    }
    for (const uid of [ownerId, adminId, memberId, outsiderId]) {
      await db.deleteFrom('users').where('id', '=', uid).execute()
    }
  })

  test('blocks unauthenticated and non-admin InviteTeamMemberAction + owner escalation', async () => {
    expect((await InviteTeamMemberAction.handle(fakeRequest({ id: String(teamId), email: 'x@example.com', role: 'owner' }))).status).toBe(401)
    expect((await InviteTeamMemberAction.handle(fakeRequest({ id: String(teamId), email: 'x@example.com', role: 'member' }, memberToken))).status).toBe(403)
    expect((await InviteTeamMemberAction.handle(fakeRequest({ id: String(teamId), email: 'x@example.com', role: 'owner' }, adminToken))).status).toBe(403)
  })

  test('AcceptTeamInviteAction requires authenticated caller matching invited_email', async () => {
    const invite = await TeamMember.create({
      teamId,
      invitedEmail: `rbac-outsider-${SEED}@example.com`,
      role: 'member',
      status: 'pending',
      invitedAt: new Date().toISOString(),
    })

    // Unauthenticated rejected
    expect((await AcceptTeamInviteAction.handle(fakeRequest({ uuid: invite.uuid, user_id: String(outsiderId) }))).status).toBe(401)
    // Wrong email caller rejected even if forging user_id
    expect((await AcceptTeamInviteAction.handle(fakeRequest({ uuid: invite.uuid, user_id: String(outsiderId) }, memberToken))).status).toBe(403)
    // Matching authenticated caller succeeds
    const ok = await AcceptTeamInviteAction.handle(fakeRequest({ uuid: invite.uuid }, outsiderToken))
    expect(ok.status).toBe(200)
    await invite.delete()
  })

  test('AcceptInviteFormAction does not bypass 2FA when existing user has two_factor_enabled', async () => {
    const invite = await TeamMember.create({
      teamId,
      invitedEmail: `rbac-outsider-${SEED}@example.com`,
      role: 'member',
      status: 'pending',
      invitedAt: new Date().toISOString(),
    })

    const res = await AcceptInviteFormAction.handle(fakeRequest({
      uuid: invite.uuid,
      password: 'StrongPass123!',
    }))

    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/login?accepted=1&two_factor=1')
    expect(res.headers.get('set-cookie')).toBeNull()
    await invite.delete()
  })

  test('CreateStatusReportUpdateAction blocks unauthenticated and cross-tenant posts', async () => {
    expect((await CreateStatusReportUpdateAction.handle(fakeRequest({ status_report_id: String(otherReportId), message: 'forged', status: 'resolved' }))).status).toBe(401)
    expect((await CreateStatusReportUpdateAction.handle(fakeRequest({ status_report_id: String(otherReportId), message: 'forged', status: 'resolved' }, ownerToken))).status).toBe(404)
  })

  test('blocks member self-escalation and admin demoting owner across dashboard team/billing/cloud actions', async () => {
    expect((await DashboardUpdateTeamMemberRoleAction.handle(fakeRequest({ id: String(memberRowId), role: 'owner' }, memberToken))).status).toBe(403)
    expect((await DashboardUpdateTeamMemberRoleAction.handle(fakeRequest({ id: String(ownerMemberRowId), role: 'member' }, adminToken))).status).toBe(403)
    expect((await DashboardInviteTeamMemberAction.handle(fakeRequest({ id: String(teamId), email: 'pwn@example.com', role: 'member' }, memberToken))).status).toBe(403)
    expect((await DashboardRemoveTeamMemberAction.handle(fakeRequest({ id: String(ownerMemberRowId) }, memberToken))).status).toBe(403)
    expect((await DashboardRemoveTeamMemberAction.handle(fakeRequest({ id: String(ownerMemberRowId) }, adminToken))).status).toBe(403)
    expect((await CreateCheckoutSessionAction.handle(fakeRequest({ team_id: String(teamId) }, memberToken))).status).toBe(403)
    expect((await CreateCheckoutSessionAction.handle(fakeRequest({ team_id: String(teamId) }, adminToken))).status).toBe(403)
    expect((await CancelSubscriptionAction.handle(fakeRequest({ team_id: String(teamId) }, memberToken))).status).toBe(403)
    expect((await SaveAwsCredentialsAction.handle(fakeRequest({ access_key_id: 'AKIA...', secret_access_key: 'sec' }, memberToken))).status).toBe(403)
  })

  test('SwitchTeamAction rejects backslash open redirect', async () => {
    const res = await SwitchTeamAction.handle(fakeRequest({ redirect: '/\\evil.com', team_id: String(teamId) }, ownerToken))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/dashboard')
  })
})

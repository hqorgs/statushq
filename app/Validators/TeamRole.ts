import { defineValidator } from '@stacksjs/validation'

/** The roles a team member can hold. */
export const TEAM_ROLES = ['owner', 'admin', 'member'] as const
export type TeamRoleName = typeof TEAM_ROLES[number]

export function isTeamRole(value: unknown): value is TeamRoleName {
  return typeof value === 'string' && (TEAM_ROLES as readonly string[]).includes(value)
}

/**
 * A team role: owner, admin or member. Whether the caller may grant that role
 * is an authorization question and stays in the action.
 */
export default defineValidator<string>({
  name: 'TeamRole',
  message: 'Choose owner, admin or member.',
  validate: value => isTeamRole(value) || 'Choose owner, admin or member.',
})

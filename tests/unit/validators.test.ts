import { describe, expect, test } from 'bun:test'
import { defineValidator } from '@stacksjs/validation'
import { validateActionPayload } from '@stacksjs/router/action-validation'
import { checkInput } from '../../app/Support/actionInput'
import { INCIDENT_STATUSES, isIncidentStatus } from '../../app/Validators/IncidentStatus'
import { isContactEmail, normalizeContactEmail } from '../../app/Validators/ContactEmail'
import { isPositiveId, toPositiveId } from '../../app/Validators/PositiveId'
import { isReportFrequency, normalizeReportFrequency } from '../../app/Validators/ReportFrequency'
import { MAX_REPORT_RECIPIENTS, splitReportRecipients } from '../../app/Validators/ReportRecipients'
import { isTeamRole } from '../../app/Validators/TeamRole'

// These run through the same resolver the router uses, so they prove the
// `app/Validators/*` files are found by name, not only that their functions work.
async function check(validations: Record<string, unknown>, data: Record<string, unknown>) {
  return validateActionPayload(data, validations as never)
}

describe('ContactEmail', () => {
  test('trims and lowercases a valid address', async () => {
    const result = await check({ email: 'ContactEmail' }, { email: '  Ada@Example.COM ' })
    expect(result.valid).toBe(true)
    expect(result.validated.email).toBe('ada@example.com')
  })

  test('refuses an address without a host or dot', async () => {
    for (const email of ['nope', 'a@b', '@example.com', 'a b@example.com', 42]) {
      const result = await check({ email: 'ContactEmail' }, { email })
      expect(result.valid).toBe(false)
      expect(result.errors.email).toEqual(['Enter a valid email address.'])
    }
  })

  test('refuses a blank or omitted address, since an action that asks for one needs it', async () => {
    expect((await check({ email: 'ContactEmail' }, { email: '' })).valid).toBe(false)
    expect((await check({ email: 'ContactEmail' }, {})).valid).toBe(false)
  })

  test('an action can keep its own wording', async () => {
    const result = await check({ email: { validator: 'ContactEmail', message: 'a valid email is required' } }, { email: 'x' })
    expect(result.errors.email).toEqual(['a valid email is required'])
  })

  test('the helpers match the validator', () => {
    expect(normalizeContactEmail(' A@B.CO ')).toBe('a@b.co')
    expect(normalizeContactEmail(undefined)).toBe('')
    expect(isContactEmail('a@b.co')).toBe(true)
    expect(isContactEmail('a@b')).toBe(false)
  })
})

describe('PositiveId', () => {
  test('turns a route or form string into a number', async () => {
    const result = await check({ id: 'PositiveId' }, { id: '42' })
    expect(result.valid).toBe(true)
    expect(result.validated.id).toBe(42)
    expect((await check({ id: 'PositiveId' }, { id: 7 })).validated.id).toBe(7)
  })

  test('refuses zero, negatives, fractions, words and blanks', async () => {
    for (const id of ['0', 0, '-1', -1, '1.5', 1.5, 'abc', '', ' ', '9007199254740993', null]) {
      const result = await check({ id: 'PositiveId' }, { id })
      expect(result.valid).toBe(false)
      expect(result.errors.id).toEqual(['A valid id is required.'])
    }
  })

  test('refuses an omitted id', async () => {
    expect((await check({ id: 'PositiveId' }, {})).valid).toBe(false)
  })

  test('the helpers match the validator', () => {
    expect(toPositiveId(' 12 ')).toBe(12)
    expect(Number.isNaN(toPositiveId('1e3'))).toBe(true)
    expect(isPositiveId(12)).toBe(true)
    expect(isPositiveId(0)).toBe(false)
  })
})

describe('TeamRole', () => {
  test('accepts owner, admin and member', async () => {
    for (const role of ['owner', 'admin', 'member'])
      expect((await check({ role: 'TeamRole' }, { role })).valid).toBe(true)
  })

  test('refuses anything else, including a different case', async () => {
    for (const role of ['king', 'Owner', '', 1]) {
      const result = await check({ role: 'TeamRole' }, { role })
      expect(result.valid).toBe(false)
      expect(result.errors.role).toEqual(['Choose owner, admin or member.'])
    }
  })

  test('an omitted role is left to the action, which defaults it', async () => {
    expect((await check({ role: 'TeamRole' }, {})).valid).toBe(true)
  })

  test('the helper matches the validator', () => {
    expect(isTeamRole('admin')).toBe(true)
    expect(isTeamRole('root')).toBe(false)
  })
})

describe('ReportFrequency', () => {
  test('trims and lowercases a known frequency', async () => {
    const result = await check({ f: 'ReportFrequency' }, { f: ' Weekly ' })
    expect(result.valid).toBe(true)
    expect(result.validated.f).toBe('weekly')
  })

  test('refuses an unknown, blank or omitted frequency', async () => {
    for (const data of [{ f: 'daily' }, { f: '' }, { f: 7 }, {}]) {
      const result = await check({ f: 'ReportFrequency' }, data)
      expect(result.valid).toBe(false)
      expect(result.errors.f).toEqual(['Choose none, weekly or monthly.'])
    }
  })

  test('the helpers match the validator', () => {
    expect(normalizeReportFrequency(' MONTHLY ')).toBe('monthly')
    expect(isReportFrequency('none')).toBe(true)
    expect(isReportFrequency('Weekly')).toBe(false)
  })
})

describe('ReportRecipients', () => {
  test('splits, trims and drops blanks, keeping each address as typed', async () => {
    const result = await check({ to: 'ReportRecipients' }, { to: ' Ops@Example.com, ,b@example.org ' })
    expect(result.valid).toBe(true)
    expect(result.validated.to).toEqual(['Ops@Example.com', 'b@example.org'])
  })

  test('an omitted or blank list is an empty list, which turns the report off', async () => {
    for (const data of [{}, { to: '' }, { to: ' , ' }]) {
      const result = await check({ to: 'ReportRecipients' }, data)
      expect(result.valid).toBe(true)
      expect(result.validated.to).toEqual([])
    }
  })

  test('names the first bad address', async () => {
    const result = await check({ to: 'ReportRecipients' }, { to: 'a@example.com, nope, also-bad' })
    expect(result.valid).toBe(false)
    expect(result.errors.to).toEqual(['\'nope\' is not a valid email address.'])
  })

  test('refuses more than the limit', async () => {
    const list = Array.from({ length: MAX_REPORT_RECIPIENTS + 1 }, (_, i) => `r${i}@example.com`).join(',')
    const result = await check({ to: 'ReportRecipients' }, { to: list })
    expect(result.valid).toBe(false)
    expect(result.errors.to).toEqual([`List up to ${MAX_REPORT_RECIPIENTS} email addresses.`])
  })

  test('the helper matches the validator', () => {
    expect(splitReportRecipients('a@x.io,b@y.io')).toEqual(['a@x.io', 'b@y.io'])
    expect(splitReportRecipients(undefined)).toEqual([])
  })
})

describe('IncidentStatus', () => {
  test('accepts each lifecycle status exactly as posted', async () => {
    for (const status of INCIDENT_STATUSES) {
      const result = await check({ status: 'IncidentStatus' }, { status })
      expect(result.valid).toBe(true)
      expect(result.validated.status).toBe(status)
    }
  })

  test('refuses other values, other cases, blanks and omissions', async () => {
    for (const data of [{ status: 'down' }, { status: 'Resolved' }, { status: ' resolved' }, { status: '' }, {}]) {
      const result = await check({ status: 'IncidentStatus' }, data)
      expect(result.valid).toBe(false)
      expect(result.errors.status).toEqual(['Choose investigating, identified, monitoring or resolved.'])
    }
  })

  test('the helper matches the validator', () => {
    expect(isIncidentStatus('monitoring')).toBe(true)
    expect(isIncidentStatus('MONITORING')).toBe(false)
  })
})

describe('checkInput', () => {
  test('returns the transformed values when everything passes', async () => {
    const input = await checkInput<{ email: string, id: number }>(
      { email: ' X@Y.CO', id: '5' },
      { email: 'ContactEmail', id: 'PositiveId' },
    )
    expect(input).toEqual({ ok: true, value: { email: 'x@y.co', id: 5 } })
  })

  test('reports the first failing field in the order the action lists them', async () => {
    const input = await checkInput(
      { id: '0', email: 'bad' },
      { email: { validator: 'ContactEmail', message: 'email first' }, id: 'PositiveId' },
    )
    expect(input).toEqual({ ok: false, field: 'email', message: 'email first' })
  })

  test('a validator that throws propagates, so the router answers 500 rather than 422', async () => {
    const broken = defineValidator({
      name: 'Broken',
      validate: () => { throw new Error('database unavailable') },
    })
    await expect(checkInput({ x: 'y' }, { x: broken } as never)).rejects.toThrow('database unavailable')
  })
})

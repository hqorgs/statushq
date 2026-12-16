import { expect, test } from 'bun:test'
import { verifyAuditRunner } from '../../scripts/lighthouse-readiness'

test('a responsive control page needs just one measurement', async () => {
  const scores = await verifyAuditRunner(async () => 0.95, 0.95)
  expect(scores).toEqual([0.95])
})

test('slow controls have separate reports and stop at the first passing control', async () => {
  const attempts: number[] = []
  const scores = await verifyAuditRunner(async (attempt) => {
    attempts.push(attempt)
    return attempt === 1 ? 0.90 : 1
  }, 0.95)
  expect(attempts).toEqual([1, 2])
  expect(scores).toEqual([0.90, 1])
})

test('a persistently slow runner fails before auditing the app', async () => {
  let calls = 0
  await expect(verifyAuditRunner(async () => {
    calls++
    return 0.93
  }, 0.95)).rejects.toThrow('Lighthouse control')
  expect(calls).toBe(3)
})

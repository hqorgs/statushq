import { describe, expect, test } from 'bun:test'
import { confirmationsFromEnv, consensusStatus, needsAnotherFailingCheck } from '../../config/regions'

/**
 * Consensus is what makes a second region *reduce* false alerts instead of
 * doubling them (stacksjs/status#1 Phase 11). The two properties that matter:
 *   1. a single-region install behaves exactly as it did before consensus, and
 *   2. with two regions, one region's blip cannot open an incident on its own.
 */
describe('consensusStatus', () => {
  test('single region reproduces "latest check wins" (down)', () => {
    expect(consensusStatus(['down'], 2)).toBe('down')
  })

  test('single region reproduces "latest check wins" (up)', () => {
    expect(consensusStatus(['up'], 2)).toBe('up')
  })

  test('two regions split down/up is SUPPRESSED to up', () => {
    expect(consensusStatus(['down', 'up'], 2)).toBe('up')
  })

  test('two regions both down confirms down', () => {
    expect(consensusStatus(['down', 'down'], 2)).toBe('down')
  })

  test('two regions down+degraded is degraded (not enough outright down)', () => {
    expect(consensusStatus(['down', 'degraded'], 2)).toBe('degraded')
  })

  test('two regions degraded+up stays up', () => {
    expect(consensusStatus(['degraded', 'up'], 2)).toBe('up')
  })

  test('three regions with a 2-region majority down confirms down', () => {
    expect(consensusStatus(['down', 'down', 'up'], 2)).toBe('down')
  })

  test('no votes is unknown (leave status untouched)', () => {
    expect(consensusStatus([], 2)).toBe('unknown')
  })

  test('a lone reporting region still alerts when the other is silent (threshold clamps to votes present)', () => {
    // Only one region reported (the other worker is down); required clamps to
    // 1, so a genuine outage is not masked by the missing region.
    expect(consensusStatus(['down'], 2)).toBe('down')
  })

  test('minRegionsToConfirm below 1 is floored to 1', () => {
    expect(consensusStatus(['down'], 0)).toBe('down')
  })
})

/**
 * Production runs with one working region, so without this a single lost
 * packet opened an incident and paged. A first single-location failure now
 * waits for a second failing check in a row.
 */
describe('needsAnotherFailingCheck', () => {
  test('a first failure from one location is held', () => {
    expect(needsAnotherFailingCheck('down', 'up', 1, ['down', 'up', 'up'], 2)).toBe(true)
  })

  test('a second failure in a row confirms it', () => {
    expect(needsAnotherFailingCheck('down', 'up', 1, ['down', 'down', 'up'], 2)).toBe(false)
  })

  test('a failure, a pass, then a failure is still only one in a row', () => {
    expect(needsAnotherFailingCheck('down', 'up', 1, ['down', 'up', 'down'], 2)).toBe(true)
  })

  test('two regions reporting are already a confirmation', () => {
    expect(needsAnotherFailingCheck('down', 'up', 2, ['down'], 2)).toBe(false)
  })

  test('a monitor already down stays down without waiting', () => {
    expect(needsAnotherFailingCheck('down', 'down', 1, ['down'], 2)).toBe(false)
  })

  test('only a down verdict is held, never up or degraded', () => {
    expect(needsAnotherFailingCheck('up', 'down', 1, ['up'], 2)).toBe(false)
    expect(needsAnotherFailingCheck('degraded', 'up', 1, ['degraded'], 2)).toBe(false)
  })

  test('a monitor that has never been checked is held too', () => {
    expect(needsAnotherFailingCheck('down', null, 1, ['down'], 2)).toBe(true)
  })

  test('one confirmation turns the hold off', () => {
    expect(needsAnotherFailingCheck('down', 'up', 1, ['down'], 1)).toBe(false)
  })

  test('the setting reads 1 to 5 and falls back to 2', () => {
    expect(confirmationsFromEnv(undefined)).toBe(2)
    expect(confirmationsFromEnv('1')).toBe(1)
    expect(confirmationsFromEnv('3')).toBe(3)
    expect(confirmationsFromEnv('0')).toBe(2)
    expect(confirmationsFromEnv('9')).toBe(2)
    expect(confirmationsFromEnv('two')).toBe(2)
  })
})

import { defineValidator } from '@stacksjs/validation'

/**
 * A row id taken from a route parameter or a form field.
 *
 * Route parameters and form posts arrive as strings, JSON bodies as numbers,
 * so the value is converted to a number first. Only a safe positive integer
 * passes: `0`, negatives, fractions, `NaN` and blank input are refused.
 */
export function toPositiveId(value: unknown): number {
  if (typeof value === 'number')
    return value
  if (typeof value === 'string' && /^\d+$/.test(value.trim()))
    return Number(value.trim())
  return Number.NaN
}

export function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export default defineValidator<number>({
  name: 'PositiveId',
  message: 'A valid id is required.',
  runWhenEmpty: true,
  transform: value => toPositiveId(value),
  validate: value => isPositiveId(value) || 'A valid id is required.',
})

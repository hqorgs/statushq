import { defineValidators } from '@stacksjs/validation'

/**
 * Short names for the validators in `app/Validators/`, merged over the
 * framework's own (`unique`, `exists`, `unique-email`).
 */
export default defineValidators({
  // Counts and durations share PositiveId's rule: a safe whole number above zero.
  'positive-integer': 'PositiveId',
})

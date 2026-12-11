import assert from 'node:assert/strict'
import type { Workload } from './run'

export async function workloads(root: string): Promise<Workload[]> {
  const { evaluateAssertion } = await import(`${root}/app/lib/assertionEval.ts`)
  const subject = { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ checks: { database: { latency: 12 } } }), responseTimeMs: 42 }
  const rule = { target: 'body', property: 'checks.database.latency', compare: 'lt', expected: '100' }
  const run = () => {
    let passed = 0
    for (let n = 0; n < 500; n++) {
      if (evaluateAssertion(rule, subject)) passed++
    }
    return passed
  }
  return [{ name: 'evaluate 500 JSON monitor assertions', run, verify: () => { assert.equal(run(), 500) } }]
}

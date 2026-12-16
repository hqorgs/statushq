// Only the independent, asset-free control page is eligible for another
// readiness check. All measured application navigations count toward the gate.
export async function verifyAuditRunner(measureControl: (attempt: number) => Promise<number>, minimum: number): Promise<number[]> {
  const scores: number[] = []
  for (let attempt = 1; attempt <= 3; attempt++) {
    const score = await measureControl(attempt)
    if (!Number.isFinite(score) || score < 0 || score > 1)
      throw new Error('Invalid Lighthouse control score')
    scores.push(score)
    if (score >= minimum)
      return scores
  }
  throw new Error(`Lighthouse control below ${minimum * 100} on all three attempts (${scores.map(score => Math.round(score * 100)).join(', ')}). Homepage was not scored.`)
}

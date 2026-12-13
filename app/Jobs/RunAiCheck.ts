import { ask } from '@stacksjs/ai'
import { log } from '@stacksjs/logging'
import { Job } from '@stacksjs/queue'
import AiCheck from '../Models/AiCheck'
import Incident from '../Models/Incident'
import { openIncident } from '../lib/maintenance'
import IncidentUpdate from '../Models/IncidentUpdate'
import Monitor from '../Models/Monitor'
import { fetchPublicMonitorUrl } from '../Support/outbound'

const MAX_PAGE_TEXT_CHARS = 6000

/** Strips a page down to its visible text, via Bun's native HTMLRewriter. */
function extractText(html: string): string {
  let text = ''
  new HTMLRewriter()
    .on('script, style, noscript', {
      element(el) {
        el.remove()
      },
    })
    .on('body', {
      text(chunk) {
        text += chunk.text
      },
    })
    .transform(new Response(html))
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_PAGE_TEXT_CHARS)
}

/**
 * Natural-language monitoring: fetches the monitor's page, strips it to
 * visible text, and asks the configured AI model whether the user's
 * plain-English assertion holds — "the pricing page shows a 'Buy now'
 * button and no error text", "the page is in English", etc. Requires AI to
 * be configured (see stacks-ai / config/ai.ts); degrades gracefully (logs,
 * doesn't crash the check queue) when it isn't, same pattern as
 * RunLighthouseAudit's missing-Chrome path.
 */
export default new Job({
  name: 'RunAiCheck',
  description: 'Run a natural-language AI check for a monitor',
  queue: 'checks',
  tries: 1,
  timeout: 60,

  async handle(payload: { monitorId: number, aiCheckId: number }) {
    const monitor = await Monitor.find(payload.monitorId)
    const aiCheck = await AiCheck.find(payload.aiCheckId)
    if (!monitor || !aiCheck) {
      log.warn(`[job] RunAiCheck: monitor ${payload.monitorId} or check ${payload.aiCheckId} not found`)
      return
    }

    const checkedAt = new Date().toISOString()

    // Scope to this specific aiCheck.id so multiple assertions on the same
    // monitor never clobber each other's open incidents.
    const findOpenAiIncident = async () =>
      (await Incident.where('monitor_id', monitor.id).where('status', '!=', 'resolved').get())
        .find((incident) => {
          try {
            const first = JSON.parse(incident.impacted_checks || '[]')[0]
            if (first?.type !== 'ai_check')
              return false
            return first.aiCheckId != null ? Number(first.aiCheckId) === Number(aiCheck.id) : first.prompt === aiCheck.prompt
          }
          catch {
            return false
          }
        })

    const recordDown = async (result: string, impacted: Record<string, unknown>): Promise<void> => {
      await aiCheck.update({ last_result: result.slice(0, 2000), last_passed: false, last_checked_at: checkedAt })
      if (await findOpenAiIncident())
        return
      await openIncident({
        monitor_id: monitor.id,
        started_at: checkedAt,
        cause: result.slice(0, 500),
        status: 'investigating',
        impacted_checks: JSON.stringify([{ type: 'ai_check', aiCheckId: aiCheck.id, prompt: aiCheck.prompt, ...impacted }]),
      })
    }

    let response: Response
    try {
      response = await fetchPublicMonitorUrl(monitor.url, {}, { allowHttp: true, maxRedirects: 3, timeoutMs: 15_000, maxBytes: 1024 * 1024 })
    }
    catch (error) {
      const message = `AI check target unreachable: ${monitor.url} - ${error instanceof Error ? error.message : String(error)}`
      log.warn(`[job] RunAiCheck: ${message}`)
      await recordDown(message, { error: error instanceof Error ? error.message : String(error) })
      return
    }

    if (!response.ok) {
      const message = `AI check target returned HTTP ${response.status}: ${monitor.url}`
      log.warn(`[job] RunAiCheck: ${monitor.name} - ${message}`)
      await recordDown(message, { status: response.status })
      return
    }

    const pageText = extractText(await response.text())

    const question = [
      'You are checking a live webpage against a monitoring assertion.',
      `Page content (truncated): """${pageText}"""`,
      `Assertion to verify: "${aiCheck.prompt}"`,
      'Respond with exactly one line starting with PASS or FAIL, followed by a one-sentence reason.',
    ].join('\n\n')

    let answer: string
    try {
      answer = await ask(question)
    }
    catch (error) {
      log.warn(`[job] RunAiCheck: AI provider unavailable or unconfigured — ${error instanceof Error ? error.message : String(error)}`)
      return
    }

    const passed = /^PASS/i.test(answer.trim())

    await aiCheck.update({
      last_result: answer.trim().slice(0, 2000),
      last_passed: passed,
      last_checked_at: checkedAt,
    })

    if (!passed) {
      if (!(await findOpenAiIncident())) {
        await openIncident({
          monitor_id: monitor.id,
          started_at: checkedAt,
          cause: `AI check failed: ${aiCheck.prompt} - ${answer.trim()}`.slice(0, 500),
          status: 'investigating',
          impacted_checks: JSON.stringify([{ type: 'ai_check', aiCheckId: aiCheck.id, prompt: aiCheck.prompt, answer }]),
        })
      }
      log.warn(`[job] RunAiCheck: ${monitor.name} - assertion failed: ${aiCheck.prompt}`)
      return
    }

    // Passed: clear any open AI incident so the recovery notification fires.
    const open = await findOpenAiIncident()
    if (open) {
      await open.update({ status: 'resolved', resolved_at: checkedAt })
      await IncidentUpdate.create({
        incident_id: open.id,
        message: 'AI check is passing again.',
        status: 'resolved',
        postedAt: checkedAt,
      })
    }
  },
})

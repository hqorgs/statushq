import { sendToDiscord, sendToSlack, sendToTeams } from '@stacksjs/chat'
import { mail } from '@stacksjs/email'
import { log } from '@stacksjs/logging'
import { Job } from '@stacksjs/queue'
import { send as sendSms } from '@stacksjs/sms'
import NotificationChannel from '../Models/NotificationChannel'
import { escapeHtml } from '../Support/html'
import { fetchPublicMonitorUrl } from '../Support/outbound'

interface NotificationPayload {
  channelId: number
  subject: string
  message: string
  /** 'critical' surfaces louder in channels that support it (Opsgenie P1, PagerDuty 'critical'). */
  severity: 'critical' | 'warning' | 'info'
  /**
   * Structured context for the generic Webhook channel so consumers can key
   * off machine-readable fields instead of parsing `message`. Present for
   * incident open/resolve notifications; absent for standalone notices (an
   * SSL expiry warning, a domain-expiry reminder), whose webhook body then
   * carries just subject/message/severity.
   */
  event?: 'incident.opened' | 'incident.resolved'
  monitor?: { id: number, name: string, url: string }
  incident?: { id: number, status: string, started_at: string }
}

/**
 * Drain the response body, then enforce a 2xx/3xx. Draining matters even on
 * success: an unconsumed Bun fetch body can hold its socket out of the
 * connection pool until GC, leaking file descriptors under notification
 * fan-out (many channels × many incidents).
 */
const NOTIFICATION_TIMEOUT_MS = 10_000

async function ensureOk(response: Response, service: string): Promise<void> {
  await response.body?.cancel().catch(() => {})
  if (!response.ok) throw new Error(`${service} responded ${response.status}`)
}

function ensureChatSent(result: { success: boolean }, service: string): void {
  // Chat transports return failed results instead of throwing. Reject the job
  // so its queue retry policy applies, without logging webhook URLs or bodies.
  if (!result.success) throw new Error(`${service} notification was not accepted`)
}

async function sendPagerDuty(config: { routingKey?: string }, payload: NotificationPayload): Promise<void> {
  if (!config.routingKey) throw new Error('pagerduty channel is missing routingKey')
  const isResolved = payload.event === 'incident.resolved'
  const dedupKey = payload.incident?.id != null ? `statushq-incident-${payload.incident.id}` : undefined
  const body: Record<string, unknown> = {
    routing_key: config.routingKey,
    event_action: isResolved ? 'resolve' : 'trigger',
    ...(dedupKey ? { dedup_key: dedupKey } : {}),
  }
  if (!isResolved) {
    body.payload = {
      summary: payload.subject,
      source: 'status',
      severity: payload.severity === 'critical' ? 'critical' : payload.severity === 'warning' ? 'warning' : 'info',
      custom_details: { message: payload.message },
    }
  }
  const response = await fetch('https://events.pagerduty.com/v2/enqueue', {
    method: 'POST',
    signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  await ensureOk(response, 'PagerDuty')
}

async function sendOpsgenie(config: { apiKey?: string }, payload: NotificationPayload): Promise<void> {
  if (!config.apiKey) throw new Error('opsgenie channel is missing apiKey')
  const alias = payload.incident?.id != null ? `statushq-incident-${payload.incident.id}` : undefined
  if (payload.event === 'incident.resolved' && alias) {
    const response = await fetch(`https://api.opsgenie.com/v2/alerts/${encodeURIComponent(alias)}/close?identifierType=alias`, {
      method: 'POST',
      signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `GenieKey ${config.apiKey}`,
      },
      body: JSON.stringify({ note: payload.message }),
    })
    await ensureOk(response, 'Opsgenie')
    return
  }

  const response = await fetch('https://api.opsgenie.com/v2/alerts', {
    method: 'POST',
    signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `GenieKey ${config.apiKey}`,
    },
    body: JSON.stringify({
      ...(alias ? { alias } : {}),
      message: payload.subject,
      description: payload.message,
      priority: payload.severity === 'critical' ? 'P1' : payload.severity === 'warning' ? 'P3' : 'P5',
    }),
  })
  await ensureOk(response, 'Opsgenie')
}

async function sendPushover(config: { userKey?: string, apiToken?: string }, payload: NotificationPayload): Promise<void> {
  if (!config.userKey || !config.apiToken) throw new Error('pushover channel is missing userKey/apiToken')
  const response = await fetch('https://api.pushover.net/1/messages.json', {
    method: 'POST',
    signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      token: config.apiToken,
      user: config.userKey,
      title: payload.subject,
      message: payload.message,
      priority: payload.severity === 'critical' ? '1' : '0',
    }),
  })
  await ensureOk(response, 'Pushover')
}

async function sendNtfy(config: { server?: string, topic?: string }, payload: NotificationPayload): Promise<void> {
  if (!config.topic) throw new Error('ntfy channel is missing topic')
  const server = (config.server || 'https://ntfy.sh').replace(/\/+$/, '')
  const response = await fetchPublicMonitorUrl(`${server}/${encodeURIComponent(config.topic)}`, {
    method: 'POST',
    headers: {
      'Title': payload.subject,
      'Priority': payload.severity === 'critical' ? 'urgent' : payload.severity === 'warning' ? 'high' : 'default',
    },
    body: payload.message,
  }, { allowHttp: true, maxRedirects: 0, timeoutMs: NOTIFICATION_TIMEOUT_MS, maxBytes: 256 * 1024 })
  await ensureOk(response, 'ntfy')
}

async function sendWebhook(config: { url?: string, headers?: Record<string, string> }, payload: NotificationPayload): Promise<void> {
  if (!config.url) throw new Error('webhook channel is missing url')
  const response = await fetchPublicMonitorUrl(config.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...config.headers },
    body: JSON.stringify({
      event: payload.event,
      severity: payload.severity,
      subject: payload.subject,
      message: payload.message,
      monitor: payload.monitor,
      incident: payload.incident,
    }),
  }, { allowHttp: true, maxRedirects: 0, timeoutMs: NOTIFICATION_TIMEOUT_MS, maxBytes: 256 * 1024 })
  await ensureOk(response, 'Webhook')
}

/**
 * Sends one notification to one channel. Dispatched once per attached
 * channel by the incident event listeners (app/Actions/Notifications/) —
 * kept as its own job (rather than inline in the listener) so a slow or
 * failing channel (a webhook endpoint timing out) doesn't block the
 * others, and so retries/backoff apply per-channel.
 */
export default new Job({
  name: 'SendNotification',
  description: 'Send a notification to one configured channel',
  queue: 'notifications',
  tries: 3,
  backoff: 30,
  timeout: 30,

  async handle(payload: NotificationPayload) {
    const channel = await NotificationChannel.find(payload.channelId)
    if (!channel || !channel.enabled) return

    let config: Record<string, any> = {}
    try {
      config = channel.config ? JSON.parse(channel.config) : {}
    }
    catch {
      log.warn(`[job] SendNotification: channel ${channel.id} has malformed config JSON`)
      return
    }

    try {
      switch (channel.type) {
        case 'email':
          if (!config.email) throw new Error('email channel is missing email address')
          await mail.sendOrFail({ to: config.email, subject: payload.subject, text: payload.message, html: `<p>${escapeHtml(payload.message)}</p>` })
          break
        case 'sms':
          if (!config.phone) throw new Error('sms channel is missing phone number')
          await sendSms({ to: config.phone, body: `${payload.subject}: ${payload.message}` })
          break
        case 'slack':
          ensureChatSent(await sendToSlack(config.webhookUrl, `*${payload.subject}*\n${payload.message}`), 'slack')
          break
        case 'discord':
          ensureChatSent(await sendToDiscord(config.webhookUrl, `**${payload.subject}**\n${payload.message}`), 'discord')
          break
        case 'teams':
          ensureChatSent(await sendToTeams(config.webhookUrl, `${payload.subject}\n${payload.message}`), 'teams')
          break
        case 'pagerduty':
          await sendPagerDuty(config, payload)
          break
        case 'opsgenie':
          await sendOpsgenie(config, payload)
          break
        case 'pushover':
          await sendPushover(config, payload)
          break
        case 'ntfy':
          await sendNtfy(config, payload)
          break
        case 'webhook':
          await sendWebhook(config, payload)
          break
        default:
          log.warn(`[job] SendNotification: unknown channel type '${channel.type}'`)
      }
    }
    catch (error) {
      log.warn(`[job] SendNotification: failed to send via ${channel.type} channel ${channel.id}: ${error instanceof Error ? error.message : String(error)}`)
      throw error // let the queue's retry/backoff handle transient failures
    }
  },
})

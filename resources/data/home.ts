/**
 * Scene data for the homepage's cinema-bento layout.
 *
 * The view stays a template: every animated line, tab, step and pillar is
 * declared here as plain data, highlighted on the server, and timed with a
 * shared millisecond clock so the desktop window and the phone tell one story
 * in lockstep. The CSS reads three custom properties per line (`--delay`,
 * `--chars`, `--dur`) and does the rest; nothing here runs in the browser.
 *
 * Honesty notes, because this is marketing copy:
 * - Multi-region probing is the self-hosted push-probe model
 *   (docs/self-hosting/scaling.md). The hosted plan is not sold as
 *   multi-region here.
 * - Custom domains are a CNAME plus your own TLS termination
 *   (docs/operate/status-pages.md), so no copy promises automatic TLS.
 * - Heartbeat URLs are the real `/api/ping/{token}` routes in routes/api.ts.
 */
import type { ProbeLine } from './highlight'
import { highlightCli, highlightConfig, highlightProbe, visibleText } from './highlight'

/** Left-pane and right-pane character budgets, so nothing clips at 1440px or 390px. */
export const LEFT_BUDGET = 44
export const RIGHT_BUDGET = 28

/** One line of a terminal, already highlighted, with its place on the clock. */
export interface TimedLine {
  html: string
  text: string
  kind: string
  delayMs: number
  chars: number
  durMs: number
  /** The three custom properties the CSS animates from, as an inline style value. */
  style: string
}

/** Typing speed: about 18ms a character, never faster than 260ms or slower than 900ms. */
export function typingDuration(chars: number): number {
  return Math.min(900, Math.max(260, chars * 18))
}

export function timed(html: string, delayMs: number, kind = 'line'): TimedLine {
  const text = visibleText(html)
  const chars = Math.max(1, text.length)
  const durMs = typingDuration(chars)
  return { html, text, kind, delayMs, chars, durMs, style: `--delay:${delayMs}ms;--chars:${chars};--dur:${durMs}ms` }
}

/** A state that appears at `inMs` and, unless it is the last one, leaves at `outMs`. */
export interface TimedState {
  label: string
  tone: 'ok' | 'warn' | 'fail' | 'info'
  inMs: number
  outMs: number | null
  final: boolean
  style: string
}

function states(list: Array<[string, TimedState['tone'], number]>): TimedState[] {
  return list.map(([label, tone, inMs], index) => {
    const next = list[index + 1]
    const outMs = next ? next[2] : null
    return { label, tone, inMs, outMs, final: !next, style: `--in:${inMs}ms;--out:${outMs ?? 0}ms` }
  })
}

// ── Hero: one incident, start to finish ─────────────────────────────────

/** The beats of the story, on one clock. */
export const BEATS = {
  checks: 0,
  slow: 1300,
  assert: 1800,
  confirm: 2300,
  incident: 2900,
  notify: 3400,
  fix: 4600,
  resolved: 5200,
} as const

const probe = (verb: string, target: string, result: string, time: string, state: ProbeLine['state']): ProbeLine => ({ verb, target, result, time, state })

/** Desktop left pane: the probe stream. */
const PROBES: Array<[ProbeLine, number]> = [
  [probe('GET', 'api.yourapp.com/health', '200', '84ms', 'ok'), BEATS.checks],
  [probe('GET', 'yourapp.com', '200', '132ms', 'ok'), 350],
  [probe('TCP', 'db.internal:5432', 'open', '6ms', 'ok'), 700],
  [probe('GET', 'api.yourapp.com/health', '200', '1.9s', 'warn'), BEATS.slow],
  [probe('ASSERT', 'latency under 800ms', 'fail', '', 'fail'), BEATS.assert],
  [probe('RETRY', 'confirm 2 of 2', 'slow', '1.8s', 'warn'), BEATS.confirm],
  [probe('OPEN', 'incident #128 API degraded', 'live', '', 'info'), BEATS.incident],
  [probe('NOTIFY', 'slack, email, 412 subs', 'sent', '', 'info'), BEATS.notify],
  [probe('GET', 'api.yourapp.com/health', '200', '91ms', 'ok'), BEATS.fix],
  [probe('CLOSE', 'resolved after 4m 12s', 'up', '', 'ok'), BEATS.resolved],
]

export const heroProbes: TimedLine[] = PROBES.map(([line, delay]) => {
  const row = timed(highlightProbe(line), delay, `probe probe--${line.state}`)
  // The row is a grid, so its visible width is the parts plus one gap each.
  return { ...row, text: [line.verb, line.target, line.result, line.time].filter(Boolean).join(' ') }
})

/** Desktop right pane: the incident timeline as subscribers read it. */
export const heroIncident: TimedLine[] = [
  timed('<span class="upd-tag upd-tag--fail">Investigating</span>', BEATS.incident, 'upd'),
  timed('API latency is elevated.', BEATS.incident + 150, 'upd-body'),
  timed('<span class="upd-tag upd-tag--info">Notified</span>', BEATS.notify, 'upd'),
  timed('412 subscribers, 2 channels', BEATS.notify + 150, 'upd-body'),
  timed('<span class="upd-tag upd-tag--warn">Monitoring</span>', BEATS.fix, 'upd'),
  timed('Fix deployed, watching.', BEATS.fix + 150, 'upd-body'),
  timed('<span class="upd-tag upd-tag--ok">Resolved</span>', BEATS.resolved, 'upd'),
  timed('Down 4m 12s, all clear.', BEATS.resolved + 150, 'upd-body'),
]

/** 90 days of uptime: one amber day long ago, and today, which dips and recovers. */
export const UPTIME_DAYS = 90
export const uptimeBars: Array<'up' | 'dip'> = Array.from({ length: UPTIME_DAYS - 1 }, (_, i) => (i === 52 ? 'dip' : 'up'))
export const todayStates = states([
  ['up', 'ok', 0],
  ['degraded', 'warn', BEATS.slow],
  ['up', 'ok', BEATS.resolved],
])
export const uptimeFigure = timed('99.99% uptime, 90 days', BEATS.resolved + 300, 'uptime-figure')

/** Phone: the public status page, on the same clock. */
export const phoneBanner = states([
  ['All systems operational', 'ok', 0],
  ['Degraded performance', 'warn', BEATS.incident],
  ['All systems operational', 'ok', BEATS.resolved],
])

export const phoneComponents: Array<{ name: string, states: TimedState[] }> = [
  { name: 'API', states: states([['Operational', 'ok', 0], ['Degraded', 'warn', BEATS.incident], ['Operational', 'ok', BEATS.resolved]]) },
  { name: 'Website', states: states([['Operational', 'ok', 0]]) },
  { name: 'Database', states: states([['Operational', 'ok', 0]]) },
]

export const phoneUpdates: TimedLine[] = [
  timed('Investigating: API is slow', BEATS.incident + 200, 'phone-upd phone-upd--fail'),
  timed('Monitoring: fix deployed', BEATS.fix + 200, 'phone-upd phone-upd--warn'),
  timed('Resolved: all clear', BEATS.resolved + 200, 'phone-upd phone-upd--ok'),
]

/** The monitor snippet under the hero CTAs: a real heartbeat ping. */
export const heroSnippet = 'curl -fsS statushq.org/api/ping/7f3a9c'
export const heroSnippetHtml = highlightCli(heroSnippet)

/** Where alerts land: real notification channels from app/Models. */
export const alertChannels = [
  { icon: 'i-hugeicons-slack', label: 'Slack' },
  { icon: 'i-hugeicons-discord', label: 'Discord' },
  { icon: 'i-hugeicons-mail-01', label: 'Email' },
  { icon: 'i-hugeicons-smart-phone-01', label: 'SMS and push' },
  { icon: 'i-hugeicons-webhook', label: 'Webhooks' },
]

// ── Band: monitor and alert tabs ────────────────────────────────────────

type Lang = 'cli' | 'config' | 'plain'

function render(lang: Lang, line: string): string {
  if (lang === 'cli')
    return highlightCli(line)
  if (lang === 'config')
    return highlightConfig(line)
  return line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export interface MonitorTab {
  id: string
  label: string
  icon: string
  title: string
  lead: string
  points: string[]
  panelTitle: string
  lines: TimedLine[]
  href: string
}

function lines(list: Array<[Lang, string]>): TimedLine[] {
  return list.map(([lang, line], index) => timed(render(lang, line), 120 + index * 140, lang))
}

export const monitorTabs: MonitorTab[] = [
  {
    id: 'http',
    label: 'HTTP & TLS',
    icon: 'i-hugeicons-globe-02',
    title: 'Checks that know what healthy means.',
    lead: 'Status codes, keywords and latency, as often as every 30 seconds, with a warning weeks before a certificate lapses.',
    points: ['Status, keyword and latency assertions', 'A failure is re-checked before anyone is paged', 'Certificate expiry warnings you set in days'],
    panelTitle: 'Monitor settings',
    lines: lines([
      ['config', '# set in the dashboard, per monitor'],
      ['config', 'url: https://api.yourapp.com/health'],
      ['config', 'interval: 30s'],
      ['config', 'expect_status: 200'],
      ['config', 'keyword: "ok"'],
      ['config', 'max_latency: 800ms'],
      ['config', 'tls_warn_days: 21'],
    ]),
    href: '/features/uptime-monitoring',
  },
  {
    id: 'heartbeats',
    label: 'Heartbeats',
    icon: 'i-hugeicons-time-schedule',
    title: 'Hear about the job that never ran.',
    lead: 'Cron jobs and workers ping a URL when they finish. Silence past the grace period opens an incident.',
    points: ['One URL per job, no agent to install', 'Report a start or a failure explicitly', 'Grace periods so a slow night is not an outage'],
    panelTitle: 'crontab',
    lines: lines([
      ['cli', '# ping when the nightly backup finishes'],
      ['cli', '0 3 * * * ./backup.sh && curl -fsS \\'],
      ['cli', '  https://statushq.org/api/ping/7f3a9c'],
      ['cli', '# or report the start and a failure'],
      ['cli', 'curl -fsS statushq.org/api/ping/7f3a9c/start'],
      ['cli', 'curl -fsS statushq.org/api/ping/7f3a9c/fail'],
    ]),
    href: '/features/cron-monitoring',
  },
  {
    id: 'regions',
    label: 'Multi-Region',
    icon: 'i-hugeicons-earth',
    title: 'Add a probe wherever you run a box.',
    lead: 'Self-hosted installs add a small worker per region. Results come back tagged, and an incident opens only when enough regions agree.',
    points: ['Push-probe model, no shared database', 'Consensus decides, one noisy path does not', 'A silent region drops out on its own'],
    panelTitle: 'Self-hosted probes',
    lines: lines([
      ['config', '# primary'],
      ['config', 'MONITOR_REGIONS=eu-central,us-west'],
      ['config', 'CONSENSUS_MIN_REGIONS=2'],
      ['config', '# each probe box'],
      ['config', 'WORKER_REGION=us-west'],
      ['cli', 'buddy queue:work --queue=checks'],
    ]),
    href: '/docs',
  },
  {
    id: 'domains',
    label: 'Custom Domains',
    icon: 'i-hugeicons-link-square-02',
    title: 'Your status page, on your domain.',
    lead: 'Set the page domain, point a CNAME at your StatusHQ host, and visitors see your brand with no watermark.',
    points: ['One CNAME per page', 'Public, password or email-domain access', 'Your logo, colours and language'],
    panelTitle: 'DNS',
    lines: lines([
      ['config', '# at your DNS provider'],
      ['config', 'type: CNAME'],
      ['config', 'name: status.yourapp.com'],
      ['config', 'target: your StatusHQ host'],
      ['cli', 'dig +short status.yourapp.com CNAME'],
    ]),
    href: '/features/status-pages',
  },
  {
    id: 'updates',
    label: 'Incident Updates',
    icon: 'i-hugeicons-megaphone-01',
    title: 'Keep everyone in the loop, in order.',
    lead: 'Post updates as you work. Subscribers get each one by email, and the status page keeps the full timeline.',
    points: ['Investigating, identified, monitoring, resolved', 'Email subscribers on every update', 'Scheduled maintenance on the same page'],
    panelTitle: 'Incident #128',
    lines: lines([
      ['plain', '14:02  Investigating  API is slow'],
      ['plain', '14:05  Identified     Slow /health query'],
      ['plain', '14:09  Monitoring     Fix deployed'],
      ['plain', '14:14  Resolved       Down 12 minutes'],
    ]),
    href: '/features/incident-management',
  },
]

// ── Band: the six-step workflow ─────────────────────────────────────────

export interface WorkflowStep {
  id: string
  /** Two-digit position, shown beside the title. */
  num: string
  title: string
  text: string
  command: string
  paneTitle: string
  output: TimedLine[]
}

function out(list: Array<[ProbeLine, number]>): TimedLine[] {
  return list.map(([line, delay]) => timed(highlightProbe(line), delay, `probe probe--${line.state}`))
}

const WORKFLOW: Array<Omit<WorkflowStep, 'num'>> = [
  {
    id: 'add',
    title: 'Add a monitor',
    text: 'Point it at a URL, a port or a domain. About ten seconds.',
    command: highlightConfig('url: https://api.yourapp.com/health'),
    paneTitle: 'First check',
    output: out([
      [probe('GET', 'api.yourapp.com/health', '200', '84ms', 'ok'), 120],
      [probe('TLS', 'certificate', 'valid', '84d', 'ok'), 420],
      [probe('DNS', 'A record', 'match', '', 'ok'), 720],
    ]),
  },
  {
    id: 'assert',
    title: 'Say what healthy means',
    text: 'Status codes, a keyword in the body, a latency ceiling.',
    command: highlightConfig('expect_status: 200  max_latency: 800ms'),
    paneTitle: 'Assertions',
    output: out([
      [probe('ASSERT', 'status is 200', 'pass', '', 'ok'), 120],
      [probe('ASSERT', 'body has "ok"', 'pass', '', 'ok'), 420],
      [probe('ASSERT', 'latency under 800ms', 'pass', '84ms', 'ok'), 720],
    ]),
  },
  {
    id: 'confirm',
    title: 'Confirm before paging',
    text: 'A first failure is held and re-checked at once, so a lost packet wakes nobody.',
    command: highlightConfig('CONSENSUS_SINGLE_LOCATION_CONFIRMATIONS=2'),
    paneTitle: 'Confirmation',
    output: out([
      [probe('GET', 'api.yourapp.com/health', '503', '2.1s', 'fail'), 120],
      [probe('HOLD', 'first failure, re-checking', 'wait', '', 'warn'), 420],
      [probe('GET', 'api.yourapp.com/health', '503', '2.0s', 'fail'), 720],
      [probe('DOWN', 'confirmed 2 of 2', 'down', '', 'fail'), 1020],
    ]),
  },
  {
    id: 'incident',
    title: 'Open the incident',
    text: 'The incident opens with the failing checks attached, and the status page follows.',
    command: highlightConfig('status_page: status.yourapp.com'),
    paneTitle: 'Incident',
    output: out([
      [probe('OPEN', 'incident #128', 'live', '', 'info'), 120],
      [probe('PAGE', 'API set to degraded', 'done', '', 'warn'), 420],
      [probe('ATTACH', 'response, headers, timing', 'saved', '', 'info'), 720],
    ]),
  },
  {
    id: 'notify',
    title: 'Notify the right people',
    text: 'Slack, Discord, email, SMS, PagerDuty, Opsgenie, ntfy or a webhook.',
    command: highlightConfig('channels: slack, email, pagerduty'),
    paneTitle: 'Notifications',
    output: out([
      [probe('SLACK', '#incidents', 'sent', '', 'info'), 120],
      [probe('PAGE', 'on-call via PagerDuty', 'sent', '', 'info'), 420],
      [probe('EMAIL', '412 subscribers', 'sent', '', 'info'), 720],
    ]),
  },
  {
    id: 'recover',
    title: 'Verify the recovery',
    text: 'Passing checks close the incident and tell everyone it is over.',
    command: highlightConfig('auto_resolve: true'),
    paneTitle: 'Recovery',
    output: out([
      [probe('GET', 'api.yourapp.com/health', '200', '91ms', 'ok'), 120],
      [probe('CLOSE', 'resolved after 4m 12s', 'up', '', 'ok'), 420],
      [probe('UPTIME', '90 days', '99.99%', '', 'ok'), 720],
    ]),
  },
]

export const workflowSteps: WorkflowStep[] = WORKFLOW.map((step, index) => ({ ...step, num: String(index + 1).padStart(2, '0') }))

// ── Band: pillars ───────────────────────────────────────────────────────

export const pillars = [
  { icon: 'i-hugeicons-activity-01', title: 'Uptime', text: 'HTTP, TCP and ping, every 30 seconds on Pro.', href: '/features/uptime-monitoring' },
  { icon: 'i-hugeicons-security-check', title: 'SSL certificates', text: 'Warned weeks before expiry, not after.', href: '/features/ssl-monitoring' },
  { icon: 'i-hugeicons-globe-02', title: 'Domains and DNS', text: 'Expiry dates and record changes, watched.', href: '/features/dns-monitoring' },
  { icon: 'i-hugeicons-time-schedule', title: 'Heartbeats', text: 'Cron jobs that go quiet open an incident.', href: '/features/cron-monitoring' },
  { icon: 'i-hugeicons-dashboard-browsing', title: 'Status pages', text: 'Your domain, your brand, no watermark.', href: '/features/status-pages' },
  { icon: 'i-hugeicons-alert-02', title: 'Incidents', text: 'Timelines, updates and maintenance windows.', href: '/features/incident-management' },
  { icon: 'i-hugeicons-notification-03', title: 'Notifications', text: 'Ten channels, from Slack to webhooks.', href: '/features/notifications' },
  { icon: 'i-hugeicons-source-code', title: 'Open source', text: 'MIT licensed. Self-host with no limits.', href: 'https://github.com/hqorgs/statushq' },
]

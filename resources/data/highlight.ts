/**
 * Server-side highlighters for the homepage's code and terminal panels.
 *
 * The homepage animates its terminals with CSS alone: every line is fully
 * rendered on the first frame and revealed with `clip-path` plus `steps()`.
 * That only works if the colouring happens here, on the server, because
 * slicing an HTML string in the browser while it types would split tags.
 *
 * These are lexers for display, not parsers. What they must never do is
 * mangle input, so each one escapes first and then wraps tokens in
 * `<span class="tok-*">`, the classes `config/css.ts` colours from the
 * shared syntax variables.
 */

/** Escape only what can open a tag or an entity. Quotes stay literal so strings still match. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The binaries a homepage command can start with. */
const BINARIES = ['curl', 'buddy', 'git', 'bun', 'dig', 'crontab']

const CLI_TOKEN = new RegExp([
  '(#[^\\n]*$)', // trailing shell comment
  '(\'(?:[^\'\\\\]|\\\\.)*\'|"(?:[^"\\\\]|\\\\.)*")', // quoted string
  '(https?:\\/\\/[^\\s]+|[a-z0-9-]+(?:\\.[a-z0-9-]+)+\\/[^\\s]*)', // url or host/path
  '(&amp;&amp;|\\|\\||\\|)', // shell operators
  '((?<![\\w-])--?[a-zA-Z][a-zA-Z0-9-]*(?:=[^\\s]+)?)', // flags
  `\\b(${BINARIES.join('|')})\\b`,
  '\\b([a-z]+:[a-z0-9:-]+)\\b', // namespaced subcommands (queue:work)
].join('|'), 'gm')

/**
 * Shell and buddy commands. A URL wins over a flag, so `--fail` inside a
 * query string is not coloured as one.
 */
export function highlightCli(command: string): string {
  return escapeHtml(command).replace(
    CLI_TOKEN,
    (match, comment, string, url, op, flag, bin, subcmd) => {
      if (comment)
        return `<span class="tok-com">${comment}</span>`
      if (string)
        return `<span class="tok-str">${string}</span>`
      if (url)
        return `<span class="tok-str">${url}</span>`
      if (op)
        return `<span class="tok-op">${op}</span>`
      if (flag)
        return `<span class="tok-flag">${flag}</span>`
      if (bin)
        return `<span class="tok-cmd">${bin}</span>`
      if (subcmd)
        return `<span class="tok-fn">${subcmd}</span>`
      return match
    },
  )
}

/**
 * `key: value` and `KEY=value` lines: monitor settings, env files, DNS
 * records. The key is the property, numbers and durations are literals,
 * quoted text is a string, and `#` starts a comment.
 */
export function highlightConfig(line: string): string {
  const safe = escapeHtml(line)
  const comment = safe.indexOf('#')
  const body = comment >= 0 ? safe.slice(0, comment) : safe
  const tail = comment >= 0 ? `<span class="tok-com">${safe.slice(comment)}</span>` : ''
  const pair = body.match(/^(\s*)([A-Za-z_][\w.-]*)(\s*[:=]\s*)(.*)$/)
  if (!pair)
    return colourValue(body) + tail
  const [, indent, key, sep, value] = pair
  return `${indent}<span class="tok-prop">${key}</span><span class="tok-op">${sep}</span>${colourValue(value ?? '')}${tail}`
}

function colourValue(value: string): string {
  return value.replace(
    /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(https?:\/\/\S+)|\b(true|false|on|off)\b|(\b\d+(?:\.\d+)?(?:ms|s|m|h|d|%)?\b)/g,
    (match, string, url, bool, num) => {
      if (string || url)
        return `<span class="tok-str">${match}</span>`
      if (bool)
        return `<span class="tok-bool">${match}</span>`
      if (num)
        return `<span class="tok-num">${match}</span>`
      return match
    },
  )
}

/** The state a probe line reports, which picks its badge colour. */
export type ProbeState = 'ok' | 'warn' | 'fail' | 'info'

export interface ProbeLine {
  /** `GET`, `TCP`, `TLS`, `PING`, or a short word like `alert`. */
  verb: string
  /** The target or the message. */
  target: string
  /** A status code, `open`, `valid`, or a short verdict. */
  result: string
  /** A latency or duration, or empty. */
  time: string
  state: ProbeState
}

/**
 * One probe result as a row: verb, target, result badge, and time. Each part
 * is escaped on its own, so a target can carry any characters at all.
 */
export function highlightProbe(line: ProbeLine): string {
  return `<span class="probe-verb">${escapeHtml(line.verb)}</span>`
    + `<span class="probe-target">${escapeHtml(line.target)}</span>`
    + `<span class="probe-badge probe-badge--${line.state}">${escapeHtml(line.result)}</span>`
    + `<span class="probe-time">${escapeHtml(line.time)}</span>`
}

/** The visible text of a highlighted line, for character budgets and tests. */
export function visibleText(html: string): string {
  return html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

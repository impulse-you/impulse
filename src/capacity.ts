// Every limit Impulse depends on, in one place, read live wherever the service will tell us.
//
// Impulse scales by itself where the service allows it: more copies of the app (autoscaler.ts), work held and
// retried when a provider says slow down (worker.ts busyFor, gateway/deliver.ts). Where only a person can raise
// a limit (a plan, a quota, more phone lines, a balance), the person has to hear early enough to act. So every
// few minutes the leading copy reads each gauge below, keeps the reading (table `capacity`, shown on the
// dashboard), and tells the people who run Impulse when one passes 70% and again at 90%: what it is, how full,
// and what raises it. A gauge that cannot be read says so; it never counts as fine.
//
// Some figures are about how Impulse is doing now rather than a ceiling: how long replies take, how often the model
// or a channel fails, webhooks not taken, queries waiting for a connection. Each copy counts its own in memory
// (metrics.ts), so every copy checks its own every five minutes (copyGauges, watchCopy), over what it counted since
// it last looked. These alert when they reach their threshold itself, at most once an hour, and are not kept in the
// table, where copies would overwrite each other's reading. Whichever copy sees it first tells the owner, once.
import { q } from './db/pool.ts'
import { jobSeconds, modelCalls, modelFailed, poolNow, sends, sizes, TURNS, webhooks, webhookUnreadable, type Counter, type Labels } from './metrics.ts'
import { REPLICA } from './replica.ts'
import { config } from './config.ts'
import { knobs as scaleKnobs } from './autoscaler.ts'
import { fetchWith } from './http.ts'

export interface Reading {
  /** How much is in use, and the most there can be, in the same unit. */
  used: number
  limit: number
  unit: string
  /** What raises the limit, said to a person. */
  raise: string
  note?: string
}

/** What a copy gauge reads over: what was counted since its last check. */
export interface Window { since: number; now: number }

export interface Gauge {
  name: string
  /** `w` is what a copy gauge reads over; a ceiling reads what is there now and needs none. */
  read(w?: Window): Promise<Reading | undefined>
  /** A figure about now, not a ceiling: alert only once it reaches its limit (the threshold), at most once an hour. */
  over?: boolean
  /** A ceiling that warns earlier than 70%, as this part of its limit (Google's quotas warn at 60%). */
  warnAt?: number
}

const WARN = 0.7
const CRITICAL = 0.9

/** Where each figure about now alerts, from the environment, with defaults that mean people are already feeling it. */
export function thresholds() {
  const n = (name: string, d: number) => {
    const v = Number(process.env[name])
    return Number.isFinite(v) && v > 0 ? v : d
  }
  return {
    /** Seconds within which 95% of replies on a copy are written. */
    turnP95S: n('IMPULSE_ALERT_TURN_P95_S', 120),
    /** Percent of model calls that failed (our own rate limit aside). */
    modelErrorPct: n('IMPULSE_ALERT_MODEL_ERROR_PCT', 10),
    /** Percent of one channel's sends its provider refused. */
    sendErrorPct: n('IMPULSE_ALERT_SEND_ERROR_PCT', 10),
    /** Webhooks a copy could not take (answered 5xx, or unreadable) between two checks. */
    webhookFailures: n('IMPULSE_ALERT_WEBHOOK_FAILURES', 5),
    /** Seconds queries waited for a database connection without a break. */
    poolWaitS: n('IMPULSE_ALERT_POOL_WAIT_S', 10),
    /** Days the first-reads pass would take to bring every Google account up to the current version of each step. */
    readsDays: n('IMPULSE_ALERT_READS_DAYS', 7),
    dayHours: n('IMPULSE_ALERT_DAY_HOURS', 6),
    /** Hours the oldest model call sent through the Message Batches API has waited for its answer. */
    batchHours: n('IMPULSE_ALERT_BATCH_HOURS', 24),
    /** The database's size, and its largest table's, in MB: warned at 70% and 90%, as a ceiling. */
    dbMb: n('IMPULSE_ALERT_DB_MB', 10_240),
    tableMb: n('IMPULSE_ALERT_TABLE_MB', 2_048),
    /** Google push watches with under 12 hours left, which the renewal pass should have renewed a day ahead. */
    watchesOverdue: n('IMPULSE_ALERT_WATCHES_OVERDUE', 50),
  }
}
/** The fewest calls or sends in a window that a failure rate is judged on: two failures of three say nothing yet. */
export const MIN_SAMPLE = 20
/** The fewest replies a p95 is judged on: on a quiet copy one long task-like turn would otherwise be the p95. */
export const MIN_REPLIES = 10

// ---- What the model API says about our limits ----------------------------------------

/** The last rate-limit headers the Claude API sent this copy (any response carries them). */
export const claudeLimits: { requests?: [number, number]; input?: [number, number]; output?: [number, number]; at?: number } = {}

/** Reads the rate-limit headers off a Claude API response. claude.ts passes every response through it. */
export function noteClaudeHeaders(h: Headers) {
  const pair = (kind: string): [number, number] | undefined => {
    const limit = Number(h.get(`anthropic-ratelimit-${kind}-limit`))
    const remaining = Number(h.get(`anthropic-ratelimit-${kind}-remaining`))
    return Number.isFinite(limit) && limit > 0 && Number.isFinite(remaining) ? [limit - remaining, limit] : undefined
  }
  const requests = pair('requests')
  if (!requests) return
  claudeLimits.requests = requests
  claudeLimits.input = pair('input-tokens')
  claudeLimits.output = pair('output-tokens')
  claudeLimits.at = Date.now()
}

const fetchJson = async (url: string, init: RequestInit = {}) => {
  const r = await fetchWith('capacity', url, { ...init, timeoutMs: 15_000 })
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`)
  return r.json() as Promise<Record<string, any>>
}

// ---- The gauges -----------------------------------------------------------------------

const GOOGLE_WARN = 0.6
const GOOGLE_RAISE = (setting: string) => `Ask Google for more on the project's Quotas page in the Cloud console (APIs and services), then set ${setting} to the new figure. Bulk work takes IMPULSE_GOOGLE_BULK_SHARE of it at most.`

export const gauges: Gauge[] = [
  {
    name: 'Claude requests per minute',
    async read() {
      // Only a recent reading counts: an idle minute says nothing about how close we are.
      if (!claudeLimits.requests || Date.now() - (claudeLimits.at ?? 0) > 10 * 60_000) return undefined
      const [used, limit] = claudeLimits.requests
      return { used, limit, unit: 'requests/min', raise: 'Anthropic raises it with the usage tier (deposits) or, beyond the top tier, on request to their sales team.' }
    },
  },
  {
    name: 'Claude input tokens per minute',
    async read() {
      if (!claudeLimits.input || Date.now() - (claudeLimits.at ?? 0) > 10 * 60_000) return undefined
      const [used, limit] = claudeLimits.input
      return { used, limit, unit: 'tokens/min', raise: 'Same as requests: Anthropic usage tier, or their sales team.' }
    },
  },
  {
    name: 'Copies of the app',
    async read() {
      const [r] = await q<{ n: number }>(`SELECT count(*)::int n FROM replicas WHERE heartbeat_at > now() - interval '45 seconds' AND NOT draining`)
      return { used: r!.n, limit: scaleKnobs().max, unit: 'copies', raise: 'IMPULSE_SCALE_MAX on Railway (each copy uses about 12 of the database\'s 500 connections, its pool and the one that listens for Chat\'s changes).' }
    },
  },
  {
    name: 'Work waiting',
    async read() {
      // The oldest job a free worker could take now: past a minute, people are waiting on us.
      const { jobs } = await import('./db/repo.ts')
      const w = await jobs.waiting()
      return { used: Math.round(w.oldestMs / 1000), limit: 60, unit: 'seconds the oldest job has waited', raise: 'More copies (the autoscaler adds them up to IMPULSE_SCALE_MAX) or more workers per copy (IMPULSE_WORKERS).', note: `${w.count} job(s) waiting` }
    },
  },
  {
    // Chat's changes go to every copy through Postgres NOTIFY (db/changes.ts). The queue fills only if a copy stops
    // reading while it still listens; full, every write that tells the screens would fail.
    name: 'Chat live queue',
    async read() {
      const [r] = await q<{ used: number }>(`SELECT pg_notification_queue_usage() * 100 AS used`)
      return { used: Math.round(Number(r!.used) * 100) / 100, limit: 100, unit: '% of the queue', raise: 'Restart the copy whose listening connection is stuck (the oldest LISTEN in pg_stat_activity), or move live updates off NOTIFY.' }
    },
  },
  {
    name: 'Database connections',
    async read() {
      const [r] = await q<{ used: number; max: number }>(`SELECT (SELECT count(*)::int FROM pg_stat_activity) used, current_setting('max_connections')::int max`)
      return { used: r!.used, limit: r!.max, unit: 'connections', raise: 'A connection pooler in front of Postgres, or fewer database connections per copy (IMPULSE_DB_POOL).' }
    },
  },
  {
    // The hourly clean-up of old rows (db/retention.ts): how far past its age the oldest row it should have removed
    // is. Two days behind means it cannot keep up (or keeps failing, which it also reports), and the tables grow.
    name: 'Clean-up of old rows',
    async read() {
      const { backlogHours } = await import('./db/retention.ts')
      return { used: Math.round(await backlogHours()), limit: 48, unit: 'hours behind', raise: 'Look for [retention] errors in the log; if it only runs out of time, raise IMPULSE_RETENTION_BATCHES (batches of IMPULSE_RETENTION_BATCH rows per rule per hour).' }
    },
  },
  {
    // The first reads of Google accounts (connect/read.ts): every account behind a step's version waits for the pass,
    // a batch a minute. Raising a version makes everyone behind on purpose, so what alerts is how long the pass would
    // take to catch up at its pace, not how many wait.
    name: 'First reads of Google accounts',
    async read() {
      const { readsBehind, readsBatch, READS_PASS_MS } = await import('./connect/read.ts')
      const behind = await readsBehind()
      const perDay = readsBatch() * (86400_000 / READS_PASS_MS)
      return { used: Math.round((behind / perDay) * 10) / 10, limit: thresholds().readsDays, unit: 'days to read every account behind', raise: 'Raise IMPULSE_READS_BATCH (accounts the first-reads pass takes a minute), within Gmail\'s per-project quota, and look for google_read errors in the log.', note: `${behind} account(s) behind` }
    },
  },
  // Google's per-project quotas (connect/quota.ts): what every copy counted, against the limits set from the Cloud
  // console. They warn at 60%, earlier than other ceilings, since the bulk work alone may use 30%.
  {
    name: 'Google Gmail quota units per minute',
    warnAt: GOOGLE_WARN,
    async read() {
      const { callsIn, googleLimits } = await import('./connect/quota.ts')
      return { used: await callsIn('gmail', 'minute'), limit: googleLimits().gmailUnitsPerMinute, unit: 'Gmail units in the last minute', raise: GOOGLE_RAISE('IMPULSE_GOOGLE_GMAIL_UNITS_PER_MINUTE') }
    },
  },
  {
    name: 'Google Calendar requests per minute',
    warnAt: GOOGLE_WARN,
    async read() {
      const { callsIn, googleLimits } = await import('./connect/quota.ts')
      return { used: await callsIn('calendar', 'minute'), limit: googleLimits().calendarPerMinute, unit: 'Calendar requests in the last minute', raise: GOOGLE_RAISE('IMPULSE_GOOGLE_CALENDAR_PER_MINUTE') }
    },
  },
  {
    name: 'Google Calendar requests per day',
    warnAt: GOOGLE_WARN,
    async read() {
      const { callsIn, googleLimits } = await import('./connect/quota.ts')
      return { used: await callsIn('calendar', 'day'), limit: googleLimits().calendarPerDay, unit: 'Calendar requests today (UTC)', raise: GOOGLE_RAISE('IMPULSE_GOOGLE_CALENDAR_PER_DAY') }
    },
  },
  {
    // A push watch Google ends unless renewed (connect/push.ts). The renewal pass renews a day ahead, so one with
    // under 12 hours left was missed: past the limit, mail and calendar changes are about to go unseen.
    name: 'Google push watches overdue for renewal',
    over: true,
    async read() {
      const [r] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM google_watches WHERE expires_at < now() + interval '12 hours'`)
      return { used: r!.n, limit: thresholds().watchesOverdue, unit: 'watches', raise: 'Look for [push] errors in the log: the renewal pass (google-watches) may be failing or paused. Accounts without a live watch are read the old way meanwhile.' }
    },
  },
  {
    // The nightly day pass (memory/day.ts): everyone whose 03:00 has come waits for it, a batch a minute. What alerts
    // is how long it would take at that pace to reach everyone already due, since a day is kept for the morning.
    name: 'Nightly day pass',
    async read() {
      const { daysBehind, dayBatch, DAY_PASS_MS } = await import('./memory/day.ts')
      const behind = await daysBehind()
      const perHour = dayBatch() * (3600_000 / DAY_PASS_MS)
      return { used: Math.round((behind / perHour) * 10) / 10, limit: thresholds().dayHours, unit: 'hours to reach everyone due', raise: 'Raise IMPULSE_DAY_BATCH (people the day pass takes a minute), and look for day job errors in the log.', note: `${behind} person(s) due` }
    },
  },
  {
    // Model calls no one waits on go through the Message Batches API (agent/batch.ts): the API answers a batch
    // within 24 hours, so a call open for longer means the pass is not running, cannot send, or keeps failing.
    name: 'Model calls waiting for a batch',
    over: true,
    async read() {
      const { openCalls } = await import('./agent/batch.ts')
      const o = await openCalls()
      return { used: Math.round((o.oldestMs / 3600_000) * 10) / 10, limit: thresholds().batchHours, unit: 'hours the oldest batched call has waited', raise: 'Look for [batch] and [pass] batch-calls errors in the log: the pass may not be running, a spending cap may be holding calls back, or the Batches API may be failing.', note: `${o.count} call(s) open` }
    },
  },
  {
    name: 'Database storage',
    async read() {
      const token = process.env.IMPULSE_RAILWAY_TOKEN
      const project = process.env.RAILWAY_PROJECT_ID
      const env = process.env.RAILWAY_ENVIRONMENT_ID
      if (!token || !project || !env) return undefined
      const d = await fetchJson('https://backboard.railway.com/graphql/v2', {
        method: 'POST',
        headers: { 'project-access-token': token, 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'query ($p: String!) { project(id: $p) { volumes { edges { node { volumeInstances { edges { node { environmentId currentSizeMB sizeMB } } } } } } } }', variables: { p: project } }),
      })
      const vols = (d.data?.project?.volumes?.edges ?? []).flatMap((e: any) => e.node.volumeInstances.edges.map((x: any) => x.node)).filter((v: any) => v.environmentId === env)
      const v = vols.sort((a: any, b: any) => b.currentSizeMB / b.sizeMB - a.currentSizeMB / a.sizeMB)[0]
      if (!v) return undefined
      return { used: Math.round(v.currentSizeMB), limit: v.sizeMB, unit: 'MB', raise: 'Grow the volume in Railway (Postgres service, Volume, Size); larger sizes need the Pro plan.' }
    },
  },
  {
    name: 'Cloud browsers running',
    async read() {
      if (!config.e2bKey) return undefined
      const list = await fetchJson('https://api.e2b.app/sandboxes', { headers: { 'X-API-Key': config.e2bKey } })
      const n = Array.isArray(list) ? list.length : 0
      // E2B does not say what the plan allows, so the figure must be set; a guessed limit would read as fine.
      const limit = Number(process.env.IMPULSE_E2B_MAX_SANDBOXES)
      if (!(limit > 0)) return undefined
      return { used: n, limit, unit: 'sandboxes', raise: 'A larger E2B plan, or a higher concurrency limit from E2B on request (then update IMPULSE_E2B_MAX_SANDBOXES).' }
    },
  },
  {
    name: 'Twilio balance',
    async read() {
      const { sid, token } = config.twilio
      if (!sid || !token) return undefined
      const d = await fetchJson(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Balance.json`, { headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` } })
      const balance = Number(d.balance)
      // How much of a comfortable balance has been spent: $15 left of $50 is 70%, $5 left is 90%.
      const comfortable = Number(process.env.IMPULSE_TWILIO_MIN_BALANCE) || 50
      const spent = Math.min(comfortable, Math.max(0, comfortable - balance))
      return { used: Math.round(spent * 100) / 100, limit: comfortable, unit: `${d.currency ?? 'USD'} spent of a ${comfortable} cushion`, raise: 'Top up Twilio, or turn on auto-recharge in the Twilio console. Calls and texts, sign-in codes included, stop at zero.', note: `balance ${balance.toFixed(2)} ${d.currency ?? 'USD'}` }
    },
  },
  {
    name: 'WhatsApp number health',
    async read() {
      const { token, phoneNumberId } = config.whatsapp
      if (!token || !phoneNumberId) return undefined
      const d = await fetchJson(`https://graph.facebook.com/v23.0/${phoneNumberId}?fields=quality_rating,status,throughput,verified_name`, { headers: { authorization: `Bearer ${token}` } })
      // Quality falls before Meta restricts a number: GREEN fine, YELLOW a warning, RED a restriction coming.
      const level = d.status !== 'CONNECTED' ? 1 : d.quality_rating === 'RED' ? 0.95 : d.quality_rating === 'YELLOW' ? 0.75 : 0
      return { used: level, limit: 1, unit: 'quality', raise: 'Fewer messages people block or report (check WhatsApp Manager, Insights). A real, verified number instead of a test number.', note: `${d.verified_name ?? ''}: ${d.status}, quality ${d.quality_rating ?? 'unknown'}, throughput ${d.throughput?.level ?? 'unknown'}` }
    },
  },
  {
    name: 'iMessage lines: new people per line today',
    async read() {
      if (!config.linq.key) return undefined
      const { channels } = await import('./gateway/channels.ts')
      const d = await channels().linq?.call('GET', '/phone_numbers')
      const lines = ((d?.phone_numbers as Array<{ line_status: string; line_type: string }> | undefined) ?? []).filter((n) => n.line_status === 'ACTIVE' && n.line_type === 'iMessage').length
      if (!lines) return undefined
      const [r] = await q<{ n: number }>(`SELECT count(*)::int n FROM identities WHERE channel = 'imessage' AND created_at > now() - interval '24 hours'`)
      // Linq: about 25 first-touch conversations per line a day is the early warning; about 50 hurts the line.
      return { used: r!.n, limit: lines * 25, unit: 'new iMessage people in 24 h', raise: 'More lines from Linq: only through the Linq account manager (support@linqapp.com); there is no API for it.', note: `${lines} line(s)` }
    },
  },
  {
    // Read from Postgres itself, so it holds without a Railway token too. The volume gauge above says how full the
    // disk is; this says the data has grown to a size worth acting on.
    name: 'Database size',
    async read() {
      const { dbBytes } = await sizes()
      return { used: Math.round(dbBytes / MB), limit: thresholds().dbMb, unit: 'MB', raise: 'Check the retention rules are keeping up (db/retention.ts) and which table grows (the largest table gauge). Then grow the volume and raise IMPULSE_ALERT_DB_MB.' }
    },
  },
  {
    name: 'Largest table',
    async read() {
      const top = (await sizes()).tables[0]
      if (!top) return undefined
      return { used: Math.round(top.bytes / MB), limit: thresholds().tableMb, unit: 'MB', raise: 'Give the table a retention rule or a partition plan, or shorten the one it has. Raise IMPULSE_ALERT_TABLE_MB once its size is expected.', note: top.name }
    },
  },
]

const MB = 1024 * 1024

// ---- Figures about now, each copy its own ---------------------------------------------------------

/** What each counter stood at when a copy gauge last asked, by the gauge that asked. */
const before = new Map<string, number>()
/** How much each series of `c` grew since the gauge `tag` last asked. */
function grown(tag: string, c: Counter): Array<{ labels: Labels; value: number }> {
  return c.all().map((s) => {
    const key = `${tag} ${JSON.stringify(s.labels)}`
    const grew = s.value - (before.get(key) ?? 0)
    before.set(key, s.value)
    return { labels: s.labels, value: grew }
  })
}
/** Forgets what the counters stood at (tests, with resetMetrics). */
export function forgetCounts() {
  before.clear()
}
const minutes = (w: Window) => `${Math.max(1, Math.round((w.now - w.since) / 60_000))} min`
const share = (part: number, whole: number) => Math.round((part / whole) * 1000) / 10

export const copyGauges: Gauge[] = [
  {
    name: 'Reply time (p95)',
    over: true,
    async read(w = { since: 0, now: Date.now() }) {
      const p = jobSeconds.quantile(0.95, w.since, (l) => TURNS.has(l.kind ?? ''))
      if (!p || p.count < MIN_REPLIES) return undefined
      return { used: Math.round(p.value), limit: thresholds().turnP95S, unit: 'seconds for 95% of replies', raise: 'Look at what replies wait on: the model (model errors, the Claude rate limits), the queue (work waiting) and slow tools in the log. More copies help only when work is waiting.', note: `${p.count} replies on copy ${REPLICA.slice(0, 8)} in ${minutes(w)}` }
    },
  },
  {
    name: 'Model errors',
    over: true,
    async read(w = { since: 0, now: Date.now() }) {
      const all = grown('model', modelCalls)
      const total = all.reduce((n, s) => n + s.value, 0)
      if (total < MIN_SAMPLE) return undefined
      const failed = all.filter((s) => modelFailed(s.labels.status ?? '') && s.value > 0).sort((a, b) => b.value - a.value)
      const n = failed.reduce((x, s) => x + s.value, 0)
      return { used: share(n, total), limit: thresholds().modelErrorPct, unit: '% of model calls failed', raise: 'Check status.anthropic.com and the [worker] errors in the log. A 400 is our own request, and 5xx and timeouts are the API.', note: `${n} of ${total} on copy ${REPLICA.slice(0, 8)} in ${minutes(w)}${failed.length ? ` (${failed.map((s) => `${s.labels.status} x${s.value}`).join(', ')})` : ''}` }
    },
  },
  {
    // One reading for every channel: the worst of those with enough sends to judge, named in the note.
    name: 'Channel send errors',
    over: true,
    async read(w = { since: 0, now: Date.now() }) {
      const by = new Map<string, { total: number; codes: Map<string, number> }>()
      for (const s of grown('sends', sends)) {
        const ch = s.labels.channel ?? 'unknown'
        const c = by.get(ch) ?? { total: 0, codes: new Map<string, number>() }
        c.total += s.value
        if (s.labels.result !== 'ok' && s.value > 0) c.codes.set(s.labels.result ?? 'unknown', s.value)
        by.set(ch, c)
      }
      const rated = [...by].filter(([, c]) => c.total >= MIN_SAMPLE).map(([ch, c]) => ({ ch, c, failed: [...c.codes.values()].reduce((a, b) => a + b, 0) }))
      const worst = rated.sort((a, b) => b.failed / b.c.total - a.failed / a.c.total)[0]
      if (!worst) return undefined
      const codes = [...worst.c.codes].sort((a, b) => b[1] - a[1]).map(([code, k]) => `${code} x${k}`).join(', ')
      return { used: share(worst.failed, worst.c.total), limit: thresholds().sendErrorPct, unit: '% of sends refused', raise: "Look the codes up in the provider's documentation. A WhatsApp 131047 is a closed 24-hour window, 131056 is pacing, and a 401 or 403 is a token or a number that needs attention.", note: `${worst.ch}, ${worst.failed} of ${worst.c.total} on copy ${REPLICA.slice(0, 8)} in ${minutes(w)}${codes ? ` (${codes})` : ''}` }
    },
  },
  {
    name: 'Webhooks not taken',
    over: true,
    async read(w = { since: 0, now: Date.now() }) {
      const failed = grown('webhooks', webhooks).filter((s) => Number(s.labels.status) >= 500).map((s) => [`${s.labels.source} ${s.labels.status}`, s.value] as const)
      const unreadable = grown('unreadable', webhookUnreadable).map((s) => [`${s.labels.source} unreadable`, s.value] as const)
      const all = [...failed, ...unreadable].filter(([, v]) => v > 0)
      const n = all.reduce((x, [, v]) => x + v, 0)
      return { used: n, limit: thresholds().webhookFailures, unit: `webhooks not taken in ${minutes(w)}`, raise: 'Look for [webhook] and [server] errors in the log. Most providers send a 5xx again (Twilio only with a fallback URL, scripts/twilio-fallback.ts), and an unreadable body is lost.', ...(all.length ? { note: `${all.map(([what, v]) => `${what} x${v}`).join(', ')} on copy ${REPLICA.slice(0, 8)}` } : {}) }
    },
  },
  {
    name: 'Database pool waiting',
    over: true,
    async read() {
      const p = poolNow({ take: true })
      if (!p) return undefined
      return { used: p.longestWaitS, limit: thresholds().poolWaitS, unit: 'seconds queries waited for a connection without a break', raise: "Something holds connections (a slow query, a long transaction) or the pool is too small for the work. IMPULSE_DB_POOL sets it per copy, within the database's max_connections.", note: `${p.inUse} of ${p.total} connections in use on copy ${REPLICA.slice(0, 8)}` }
    },
  },
]

// ---- One pass -------------------------------------------------------------------------

export interface Status {
  name: string
  level: 'ok' | 'warn' | 'critical' | 'unknown'
  reading?: Reading
  error?: string
}

export type Alert = (key: string, text: string, every?: number) => Promise<void>

/** How full a reading is: a ceiling warns at 70% and again at 90%, a figure about now only once it reaches its limit. */
export function levelOf(g: Pick<Gauge, 'over' | 'warnAt'>, r: Reading): Status['level'] {
  const part = r.limit > 0 ? r.used / r.limit : 0
  if (g.over) return part >= 1 ? 'critical' : 'ok'
  return part >= CRITICAL ? 'critical' : part >= (g.warnAt ?? WARN) ? 'warn' : 'ok'
}

/** Reads each gauge in `list` over `w`, keeps the readings when `keep`, and alerts on any that are filling up. */
async function check(list: Gauge[], w: Window, alert: Alert, keep: boolean): Promise<Status[]> {
  const out: Status[] = []
  for (const g of list) {
    let s: Status
    try {
      const r = await g.read(w)
      s = r ? { name: g.name, reading: r, level: levelOf(g, r) } : { name: g.name, level: 'unknown' }
    } catch (err) {
      s = { name: g.name, level: 'unknown', error: String(err instanceof Error ? err.message : err).slice(0, 200) }
    }
    out.push(s)
    if (keep) await q(
      `INSERT INTO capacity (name, level, used, "limit", unit, note, read_at) VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (name) DO UPDATE SET level = $2, used = $3, "limit" = $4, unit = $5, note = $6, read_at = now()`,
      [s.name, s.level, s.reading?.used ?? null, s.reading?.limit ?? null, s.reading?.unit ?? null, s.error ?? s.reading?.note ?? null],
    )
    if ((s.level === 'warn' || s.level === 'critical') && s.reading) {
      const r = s.reading
      const pct = Math.round((r.used / r.limit) * 100)
      const text = `${s.name} is at ${pct}% (${r.used} of ${r.limit} ${r.unit})${r.note ? `, ${r.note}` : ''}. ${s.level === 'critical' ? 'Act now: ' : 'To raise it: '}${r.raise}`
      // A figure about now is said again within the hour if it lasts; a ceiling once a day per level.
      if (g.over) await alert(`health:${s.name}`, text, 3600_000)
      else await alert(`capacity:${s.name}:${s.level}`, text)
    }
  }
  return out
}

/** Reads every ceiling, keeps the readings, and alerts on any that are filling up (the leading copy). Returns what it saw. */
export async function watch(alert: Alert = defaultAlert, now = Date.now()): Promise<Status[]> {
  return check(gauges, { since: now, now }, alert, true)
}

/** When this copy last checked its own figures: each check reads what was counted since. */
let lastCopyCheck = Date.now()

/** Checks this copy's own figures about now (copyGauges) since its last check, and alerts on any past its threshold. */
export async function watchCopy(alert: Alert = defaultAlert, now = Date.now()): Promise<Status[]> {
  const w = { since: lastCopyCheck, now }
  lastCopyCheck = now
  return check(copyGauges, w, alert, false)
}

async function defaultAlert(key: string, text: string, every?: number) {
  const { alertOwner } = await import('./safety/alerts.ts')
  await alertOwner(key, text, every)
}

// The leading copy reads everything every five minutes (worker.ts runs registered ticks on the leader only).
const { onCopyTick, onTick } = await import('./ticks.ts')
onTick('capacity', 5 * 60_000, () => watch())
// Every copy checks what it alone has counted, every five minutes.
onCopyTick('health', 5 * 60_000, () => watchCopy())

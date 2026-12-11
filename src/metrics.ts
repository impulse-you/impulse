// What this copy of the app is doing, counted in memory, for a scraper to read at /metrics in Prometheus's text
// format and for the alerts in capacity.ts. Nothing here costs anything while idle: no collector, no agent, no paid
// service. Each copy counts its own and labels every series with its replica id; a scraper sums or takes the worst.
//
// Two kinds of figure:
// - Counted as things happen (jobs, model calls, sends, webhooks), with one-line hooks where they happen. They live
//   in this process only, so a restart starts them again from zero, which is what Prometheus expects.
// - Read when asked (the queue, the database's size, the pool), from Postgres and the pool itself. A scrape reads
//   them at most every 15 s, one read at a time, and a database that cannot be reached leaves the counted figures
//   still answering.
//
// No imports at load but the replica id, so pool.ts, claude.ts and deliver.ts can import it freely.
import { createHash, timingSafeEqual } from 'node:crypto'
import { REPLICA } from './replica.ts'

export type Labels = Record<string, string>

/** Past this many label sets one metric folds new ones into "other": a label that came from outside cannot grow it for ever. */
export const MAX_SERIES = 200

const keyOf = (labels: Labels) => JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)))
const labelsOf = (key: string): Labels => Object.fromEntries(JSON.parse(key) as Array<[string, string]>)

abstract class Metric {
  protected series = new Map<string, unknown>()
  readonly name: string
  readonly help: string
  readonly type: 'counter' | 'histogram'
  constructor(name: string, help: string, type: 'counter' | 'histogram') {
    this.name = name
    this.help = help
    this.type = type
    metrics.push(this)
  }
  /** The series' key, or the "other" one once this metric holds MAX_SERIES. */
  protected key(labels: Labels): string {
    const k = keyOf(labels)
    if (this.series.has(k) || this.series.size < MAX_SERIES) return k
    return keyOf(Object.fromEntries(Object.keys(labels).map((l) => [l, 'other'])))
  }
  abstract lines(): string[]
  /** Forgets every count (tests). */
  reset() {
    this.series.clear()
  }
}

export class Counter extends Metric {
  constructor(name: string, help: string) {
    super(name, help, 'counter')
  }
  inc(labels: Labels = {}, n = 1) {
    const k = this.key(labels)
    this.series.set(k, ((this.series.get(k) as number | undefined) ?? 0) + n)
  }
  /** Every label set and its count. */
  all(): Array<{ labels: Labels; value: number }> {
    return [...this.series].map(([k, v]) => ({ labels: labelsOf(k), value: v as number }))
  }
  lines() {
    return this.all().map((s) => `${this.name}${fmt(s.labels)} ${s.value}`)
  }
}

/** Seconds a reply or a claim may take, from a blink to the job's own limit. */
export const SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60, 120, 300, 600]

interface Buckets { counts: number[]; sum: number; count: number }

export class Histogram extends Metric {
  /** The latest observations with when they were made, for a quantile over a recent window (alerts, the dashboard). */
  private recent: Array<{ at: number; key: string; v: number }> = []
  readonly bounds: number[]
  readonly keep: number
  /** Which label sets are kept for quantile(); the rest are only counted in buckets. */
  readonly remember: (l: Labels) => boolean
  constructor(name: string, help: string, o: { bounds?: number[]; keep?: number; remember?: (l: Labels) => boolean } = {}) {
    super(name, help, 'histogram')
    this.bounds = o.bounds ?? SECONDS
    this.keep = o.keep ?? 5_000
    this.remember = o.remember ?? (() => true)
  }
  observe(labels: Labels, v: number, now = Date.now()) {
    const k = this.key(labels)
    let b = this.series.get(k) as Buckets | undefined
    if (!b) this.series.set(k, (b = { counts: this.bounds.map(() => 0), sum: 0, count: 0 }))
    for (let i = 0; i < this.bounds.length; i++) if (v <= this.bounds[i]!) b.counts[i]!++
    b.sum += v
    b.count++
    if (this.remember(labels)) this.recent.push({ at: now, key: k, v })
    if (this.recent.length > this.keep) this.recent.splice(0, this.recent.length - this.keep)
  }
  /** The `q` quantile (0.95 for p95) of what was observed since `since`, for label sets `which` accepts; undefined when nothing was. */
  quantile(q: number, since: number, which: (l: Labels) => boolean = () => true): { value: number; count: number } | undefined {
    const vs = this.recent.filter((r) => r.at > since && which(labelsOf(r.key))).map((r) => r.v).sort((a, b) => a - b)
    if (!vs.length) return undefined
    return { value: vs[Math.min(vs.length - 1, Math.ceil(q * vs.length) - 1)]!, count: vs.length }
  }
  lines() {
    const out: string[] = []
    for (const [k, raw] of this.series) {
      const b = raw as Buckets
      const l = labelsOf(k)
      this.bounds.forEach((le, i) => out.push(`${this.name}_bucket${fmt({ ...l, le: String(le) })} ${b.counts[i]}`))
      out.push(`${this.name}_bucket${fmt({ ...l, le: '+Inf' })} ${b.count}`, `${this.name}_sum${fmt(l)} ${round(b.sum)}`, `${this.name}_count${fmt(l)} ${b.count}`)
    }
    return out
  }
  override reset() {
    super.reset()
    this.recent = []
  }
}

const metrics: Metric[] = []
const round = (v: number) => Math.round(v * 1e6) / 1e6
const escape = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
/** A label set as Prometheus writes it, this copy's id first. */
const fmt = (l: Labels) => `{${Object.entries({ replica: REPLICA, ...l }).map(([k, v]) => `${k}="${escape(v)}"`).join(',')}}`

// ---- What is counted --------------------------------------------------------------------------------------------

/** The job kinds that are a reply someone is waiting on. */
export const TURNS = new Set(['agent_turn', 'group_turn'])
/**
 * Jobs by kind: agent_turn and group_turn are replies being written, the turn a person waits on. Only replies are
 * kept for the recent quantiles, 20,000 of them: over half an hour at the busiest a copy has been measured to run.
 */
export const jobSeconds = new Histogram('impulse_job_seconds', 'How long one job ran, by kind. agent_turn and group_turn are replies.', { keep: 20_000, remember: (l) => TURNS.has(l.kind ?? '') })
/** How long the claim statement took (not how long a job waited to be claimed: impulse_queue_oldest_seconds says that). */
export const claimSeconds = new Histogram('impulse_job_claim_seconds', 'How long asking the queue for the next job took, the statement itself.')
export const modelCalls = new Counter('impulse_model_calls_total', 'Model calls by result: the HTTP status, or timeout or network when there was none.')
export const sends = new Counter('impulse_sends_total', 'Messages handed to a channel provider, by channel and result: ok, or the code the provider refused it with.')
export const pushSent = new Counter('impulse_push_sent_total', 'Notifications handed to a push service, by service (fcm for the Android app) and result: ok, gone (the device is no longer registered), or the status it was refused with.')
export const webhooks = new Counter('impulse_webhooks_total', 'Webhook requests answered, by source and HTTP status. A 5xx was not stored, and the provider sends it again.')
export const listenLost = new Counter('impulse_listen_lost_total', 'Times this copy lost its listening connection. Until it is back, its workers ask for work every quarter second and Chat changes are not heard.')
export const webhookUnreadable = new Counter('impulse_webhook_unreadable_total', 'Signed webhook bodies that could not be read and were dropped, by source.')
export const googlePushDropped = new Counter('impulse_google_push_dropped_total', 'Google push notifications acknowledged and dropped, by kind (calendar, gmail) and why: a channel or mailbox no longer watched, or a body that could not be read.')
export const mailBodiesRead = new Counter('impulse_mail_bodies_read_total', 'Mails given to the model in full, because their preview did not say what was asked of the person or by when. At most five a read of an account.')
export const mailDeadlinesPlanned = new Counter('impulse_mail_deadlines_planned_total', 'Deadlines found in mail and planned as reminders: a notice now and a last call the day before.')
export const mailUrgentRaised = new Counter('impulse_mail_urgent_raised_total', 'Things a read of mail said could not wait for the morning, raised at night as a wake of their own. At most one a night for one person.')
export const pageWrites = new Counter('impulse_page_data_writes_total', 'Changes sent to what is entered on pages, by result: ok, or why it was refused (full, locked, limited, bad, gone).')
export const exportsBuilt = new Counter('impulse_exports_total', 'Data exports built, by result: ready, or failed (the error is on the exports row).')

/** Times `work` into `h` under `labels`, whether it ends well or not. */
export async function timed<T>(h: Histogram, labels: Labels, work: Promise<T>): Promise<T> {
  const t0 = performance.now()
  try {
    return await work
  } finally {
    h.observe(labels, (performance.now() - t0) / 1000)
  }
}

/** The result a model call is counted under: its HTTP status, else whether it timed out or never connected. */
export function modelResult(err: unknown): string {
  const status = (err as { status?: unknown } | null)?.status
  if (typeof status === 'number') return String(status)
  return /time(d)? ?out|abort/i.test(`${(err as Error)?.name} ${(err as Error)?.message}`) ? 'timeout' : 'network'
}

/** Counts one model call as it ends. */
export async function modelCall<T>(call: Promise<T>): Promise<T> {
  try {
    const out = await call
    modelCalls.inc({ status: '200' })
    return out
  } catch (err) {
    modelCalls.inc({ status: modelResult(err) })
    throw err
  }
}

/** Counts a part a channel took, and hands back what it said. */
export function sendOk<T>(channel: string, out: T): T {
  sends.inc({ channel, result: 'ok' })
  return out
}

/** Counts a part a channel refused, by the code it gave (deliver.ts errorCode), and hands back the error to throw. */
export function sendRefused(channel: string, code: string, err: unknown): unknown {
  sends.inc({ channel, result: code })
  return err
}

/**
 * Whether a model call's result counts against the model: anything but a success and our own rate limit (429),
 * which is a ceiling the capacity watch reads off every response, not the model failing.
 */
export const modelFailed = (status: string) => status !== '200' && status !== '429'

/** The webhooks Impulse answers, by path: anything else is "other", so a made-up path adds no series. */
const WEBHOOKS = new Set(['whatsapp', 'telegram', 'twilio/sms', 'twilio/status', 'twilio/voice', 'linq', 'resend', 'google/calendar', 'google/gmail'])
export const webhookSource = (path: string) => {
  const s = path.replace(/^\/api\/webhooks\//, '').replace(/\/+$/, '')
  return WEBHOOKS.has(s) ? s : 'other'
}

// ---- The pool ------------------------------------------------------------------------------------------------

/** What pg.Pool says about itself. */
interface PoolLike { totalCount: number; idleCount: number; waitingCount: number }
let pool: PoolLike | undefined
let sampler: NodeJS.Timeout | undefined
const waits = { since: undefined as number | undefined, longestMs: 0 }

/**
 * Watches the pool (db/pool.ts hands it over as it is made): once a second, whether anything is waiting for a
 * connection, and so for how long requests have waited without a break. It only reads three numbers the pool keeps.
 */
export function watchPool(p: PoolLike, everyMs = 1000) {
  pool = p
  sampler ??= setInterval(() => samplePool(), everyMs)
  sampler.unref?.()
}

/** One look at the pool. */
export function samplePool(now = Date.now()) {
  if (pool && pool.waitingCount > 0) {
    waits.since ??= now
    waits.longestMs = Math.max(waits.longestMs, now - waits.since)
  } else waits.since = undefined
}

/** The pool now, and the longest stretch anything waited for a connection since the last time this was asked with `take`. */
export function poolNow(o: { take?: boolean } = {}): { total: number; inUse: number; waiting: number; longestWaitS: number } | undefined {
  if (!pool) return undefined
  const out = { total: pool.totalCount, inUse: pool.totalCount - pool.idleCount, waiting: pool.waitingCount, longestWaitS: Math.round(waits.longestMs / 100) / 10 }
  // A wait still going on is counted again, from its start, at the next look.
  if (o.take) waits.longestMs = 0
  return out
}

// ---- Read from Postgres when asked -----------------------------------------------------------------------------

export interface DbFigures {
  /** Work a free worker could take now, by kind and priority, and how long the oldest of it has waited. */
  waiting: Array<{ kind: string; priority: number; count: number; oldestS: number }>
  /** Jobs being run now, by kind. */
  running: Array<{ kind: string; count: number }>
  /** Jobs closed in the last hour with their tries used up and an error: work that did not happen. */
  dead: Array<{ kind: string; count: number }>
  /** How full Postgres's LISTEN/NOTIFY queue is, 0 to 1 (Chat's live changes go through it). */
  notifyUsage: number
  dbBytes: number
  /** The largest tables, indexes and all. */
  tables: Array<{ name: string; bytes: number }>
  /** Model calls through the Message Batches API not answered yet, and how long the oldest has waited (agent/batch.ts). */
  batchOpen: number
  batchOldestS: number
}

/** How long a reading from Postgres is reused: a scraper every 15 s or faster costs one read. */
export const DB_EVERY_MS = 15_000
let cached: { at: number; figures: DbFigures } | undefined
let reading: Promise<DbFigures> | undefined

/** Postgres's figures, at most DB_EVERY_MS old, one read at a time however many ask at once. */
export async function dbFigures(now = Date.now()): Promise<DbFigures> {
  if (cached && now - cached.at < DB_EVERY_MS) return cached.figures
  reading ??= readDb()
    .then((figures) => ((cached = { at: Date.now(), figures }), figures))
    .finally(() => (reading = undefined))
  return reading
}

/** Forgets the cached reading (tests). */
export function forgetDb() {
  cached = undefined
}

async function readDb(): Promise<DbFigures> {
  const { jobs } = await import('./db/repo.ts')
  const { q } = await import('./db/pool.ts')
  const { openCalls } = await import('./agent/batch.ts')
  const [g, [n], size, batch] = await Promise.all([
    jobs.gauges(),
    q<{ usage: number }>(`SELECT pg_notification_queue_usage() AS usage`),
    sizes(),
    openCalls(),
  ])
  return { ...g, notifyUsage: Number(n!.usage), ...size, batchOpen: batch.count, batchOldestS: batch.oldestMs / 1000 }
}

/** The database's size and its five largest tables, from the catalog: no table is read. */
export async function sizes(): Promise<{ dbBytes: number; tables: Array<{ name: string; bytes: number }> }> {
  const { q } = await import('./db/pool.ts')
  const [[d], tables] = await Promise.all([
    q<{ bytes: string }>(`SELECT pg_database_size(current_database()) AS bytes`),
    q<{ name: string; bytes: string }>(`SELECT c.relname AS name, pg_total_relation_size(c.oid) AS bytes FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 2 DESC LIMIT 5`),
  ])
  return { dbBytes: Number(d!.bytes), tables: tables.map((t) => ({ name: t.name, bytes: Number(t.bytes) })) }
}

// ---- The scrape ------------------------------------------------------------------------------------------------

/**
 * Who may read /metrics: off (404) unless IMPULSE_METRICS_TOKEN is set, and then only with it as a bearer token,
 * compared in constant time. The figures name no person, but they say how busy Impulse is.
 */
export function metricsAccess(authorization: string | undefined, token = process.env.IMPULSE_METRICS_TOKEN): 'off' | 'refused' | 'ok' {
  if (!token) return 'off'
  const given = /^Bearer (.+)$/i.exec(authorization ?? '')?.[1] ?? ''
  const digest = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(digest(given), digest(token)) ? 'ok' : 'refused'
}

/** One gauge family, as Prometheus writes it. */
function family(name: string, help: string, rows: Array<[Labels, number]>, type = 'gauge'): string[] {
  return [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...rows.map(([l, v]) => `${name}${fmt(l)} ${round(v)}`)]
}

/** Everything this copy knows, in Prometheus's text format (version 0.0.4). */
export async function render(now = Date.now()): Promise<string> {
  const out: string[] = []
  for (const m of metrics) out.push(`# HELP ${m.name} ${m.help}`, `# TYPE ${m.name} ${m.type}`, ...m.lines())
  const p = poolNow()
  if (p) {
    out.push(...family('impulse_db_pool_connections', 'Connections this copy holds to Postgres, by state.', [[{ state: 'in_use' }, p.inUse], [{ state: 'idle' }, p.total - p.inUse]]))
    out.push(...family('impulse_db_pool_waiting', 'Queries waiting for a free connection in this copy now.', [[{}, p.waiting]]))
  }
  const { passEnded } = await import('./passes.ts')
  out.push(...family('impulse_pass_age_seconds', 'Seconds since each periodic pass last ended, on the copy that leads.', [...passEnded].map(([pass, at]) => [{ pass }, (now - at) / 1000])))
  try {
    const { hub } = await import('./web/live.ts')
    out.push(...family('impulse_live_streams', 'Chat live streams this copy holds open.', [[{}, hub.size()]]))
  } catch { /* the live hub is not part of this process */ }
  try {
    const { pageHub } = await import('./web/pagelive.ts')
    out.push(...family('impulse_page_streams', 'Streams of pages people fill in that this copy holds open.', [[{}, pageHub.size()]]))
  } catch { /* the page hub is not part of this process */ }
  const { listener } = await import('./db/listen.ts')
  // Only while something wants to hear (workers, or a live stream): a copy with neither has no reason to listen.
  if (listener.wanted()) out.push(...family('impulse_listening', 'Whether this copy hears NOTIFY now: wakes for its workers and Chat changes. While 0, its workers ask for work every quarter second.', [[{}, listener.up() ? 1 : 0]]))
  try {
    const d = await dbFigures(now)
    out.push(
      ...family('impulse_db_up', 'Whether Postgres answered this scrape.', [[{}, 1]]),
      ...family('impulse_queue_waiting', 'Jobs a free worker could take now, by kind and priority (0 is what a person waits on).', d.waiting.map((w) => [{ kind: w.kind, priority: String(w.priority) }, w.count])),
      ...family('impulse_queue_oldest_seconds', 'How long the oldest job a free worker could take has waited, by kind and priority.', d.waiting.map((w) => [{ kind: w.kind, priority: String(w.priority) }, w.oldestS])),
      ...family('impulse_jobs_running', 'Jobs being run now on any copy, by kind. agent_turn and group_turn are replies.', d.running.map((r) => [{ kind: r.kind }, r.count])),
      ...family('impulse_jobs_dead', 'Jobs closed in the last hour with their tries used up, by kind.', d.dead.map((r) => [{ kind: r.kind }, r.count])),
      ...family('impulse_notify_queue_usage', 'How full the LISTEN/NOTIFY queue is, 0 to 1.', [[{}, d.notifyUsage]]),
      ...family('impulse_db_bytes', 'The size of the database.', [[{}, d.dbBytes]]),
      ...family('impulse_db_table_bytes', 'The largest tables, indexes included.', d.tables.map((t) => [{ table: t.name }, t.bytes])),
      ...family('impulse_batch_calls_open', 'Model calls through the Message Batches API not answered yet (waiting to be sent, or in a batch).', [[{}, d.batchOpen]]),
      ...family('impulse_batch_oldest_seconds', 'How long the oldest model call through the Message Batches API has waited for its answer.', [[{}, d.batchOldestS]]),
    )
  } catch (err) {
    out.push(...family('impulse_db_up', 'Whether Postgres answered this scrape.', [[{}, 0]]))
    console.warn('[metrics] postgres figures not read:', String(err instanceof Error ? err.message : err).slice(0, 160))
  }
  return out.join('\n') + '\n'
}

/** What the owner's dashboard shows of this copy's health (web/admin.ts): the same figures as /metrics, summed. */
export async function health(now = Date.now()) {
  const sum = (c: Counter, which: (l: Labels) => boolean = () => true) => c.all().filter((s) => which(s.labels)).reduce((n, s) => n + s.value, 0)
  const recent = now - 15 * 60_000
  const turns = (l: Labels) => TURNS.has(l.kind ?? '')
  const seconds = (q: number) => {
    const r = jobSeconds.quantile(q, recent, turns)
    return r ? Math.round(r.value * 10) / 10 : null
  }
  const channels = new Map<string, { sent: number; refused: number }>()
  for (const s of sends.all()) {
    const c = channels.get(s.labels.channel ?? 'unknown') ?? { sent: 0, refused: 0 }
    if (s.labels.result === 'ok') c.sent += s.value
    else c.refused += s.value
    channels.set(s.labels.channel ?? 'unknown', c)
  }
  let live: number | null = null
  try {
    live = (await import('./web/live.ts')).hub.size()
  } catch { /* the live hub is not part of this process */ }
  const d = await dbFigures(now).catch(() => undefined)
  const waiting = d?.waiting.filter((w) => w.priority === 0) ?? []
  return {
    replica: REPLICA.slice(0, 8),
    replies: { p50: seconds(0.5), p95: seconds(0.95), count: jobSeconds.quantile(0.5, recent, turns)?.count ?? 0 },
    model: { calls: sum(modelCalls), failed: sum(modelCalls, (l) => modelFailed(l.status ?? '')) },
    channels: [...channels].map(([channel, c]) => ({ channel, ...c })).sort((a, b) => a.channel.localeCompare(b.channel)),
    webhooks: { taken: sum(webhooks, (l) => Number(l.status) < 300), failed: sum(webhooks, (l) => Number(l.status) >= 500) + sum(webhookUnreadable) },
    pool: poolNow() ?? null,
    liveStreams: live,
    db: d
      ? {
          waiting: waiting.reduce((n, w) => n + w.count, 0),
          oldestS: waiting.reduce((n, w) => Math.max(n, w.oldestS), 0),
          later: d.waiting.filter((w) => w.priority !== 0).reduce((n, w) => n + w.count, 0),
          runningReplies: d.running.filter((r) => TURNS.has(r.kind)).reduce((n, r) => n + r.count, 0),
          running: d.running.reduce((n, r) => n + r.count, 0),
          dead: d.dead.reduce((n, r) => n + r.count, 0),
          notifyPct: Math.round(d.notifyUsage * 10_000) / 100,
          dbMb: Math.round(d.dbBytes / 1024 / 1024),
          tables: d.tables.map((t) => ({ name: t.name, mb: Math.round(t.bytes / 1024 / 1024) })),
        }
      : null,
  }
}

export type Health = Awaited<ReturnType<typeof health>>

/** Forgets every count (tests). */
export function resetMetrics() {
  for (const m of metrics) m.reset()
  waits.since = undefined
  waits.longestMs = 0
  cached = undefined
}

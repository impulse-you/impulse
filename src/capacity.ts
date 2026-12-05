// Every limit Impulse depends on, in one place, read live wherever the service will tell us.
//
// Impulse scales by itself where the service allows it: more copies of the app (autoscaler.ts), work held and
// retried when a provider says slow down (worker.ts busyFor, gateway/deliver.ts). Where only a person can raise
// a limit (a plan, a quota, more phone lines, a balance), the person has to hear early enough to act. So every
// few minutes the leading copy reads each gauge below, keeps the reading (table `capacity`, shown on the
// dashboard), and tells the people who run Impulse when one passes 70% and again at 90%: what it is, how full,
// and what raises it. A gauge that cannot be read says so; it never counts as fine.
import { q } from './db/pool.ts'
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

export interface Gauge {
  name: string
  read(): Promise<Reading | undefined>
}

const WARN = 0.7
const CRITICAL = 0.9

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
]

// ---- One pass -------------------------------------------------------------------------

export interface Status {
  name: string
  level: 'ok' | 'warn' | 'critical' | 'unknown'
  reading?: Reading
  error?: string
}

/** Reads every gauge, keeps the readings, and alerts on any that are filling up. Returns what it saw. */
export async function watch(alert: (key: string, text: string) => Promise<void> = defaultAlert): Promise<Status[]> {
  const out: Status[] = []
  for (const g of gauges) {
    let s: Status
    try {
      const r = await g.read()
      if (!r) s = { name: g.name, level: 'unknown' }
      else {
        const share = r.limit > 0 ? r.used / r.limit : 0
        s = { name: g.name, reading: r, level: share >= CRITICAL ? 'critical' : share >= WARN ? 'warn' : 'ok' }
      }
    } catch (err) {
      s = { name: g.name, level: 'unknown', error: String(err instanceof Error ? err.message : err).slice(0, 200) }
    }
    out.push(s)
    await q(
      `INSERT INTO capacity (name, level, used, "limit", unit, note, read_at) VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (name) DO UPDATE SET level = $2, used = $3, "limit" = $4, unit = $5, note = $6, read_at = now()`,
      [s.name, s.level, s.reading?.used ?? null, s.reading?.limit ?? null, s.reading?.unit ?? null, s.error ?? s.reading?.note ?? null],
    )
    if ((s.level === 'warn' || s.level === 'critical') && s.reading) {
      const r = s.reading
      const pct = Math.round((r.used / r.limit) * 100)
      await alert(`capacity:${s.name}:${s.level}`, `${s.name} is at ${pct}% (${r.used} of ${r.limit} ${r.unit})${r.note ? `, ${r.note}` : ''}. ${s.level === 'critical' ? 'Act now: ' : 'To raise it: '}${r.raise}`)
    }
  }
  return out
}

async function defaultAlert(key: string, text: string) {
  const { alertOwner } = await import('./safety/alerts.ts')
  await alertOwner(key, text)
}

// The leading copy reads everything every five minutes (worker.ts runs registered ticks on the leader only).
const { onTick } = await import('./ticks.ts')
onTick('capacity', 5 * 60_000, () => watch())

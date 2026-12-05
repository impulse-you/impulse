// The owner's dashboard (/admin): how the product is doing, from our own database. "Active" always
// means the person wrote to their Impulse, never that they merely signed in. Only people listed in
// IMPULSE_ADMIN_PHONES may read it. Nothing here shows message text or any one person's data.
import { body, json, route, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { q } from '../db/pool.ts'

/** Phone numbers allowed to see the dashboard: IMPULSE_ADMIN_PHONES. */
import { isAdmin } from '../admins.ts'
export { isAdmin }

function admin(ctx: Ctx) {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  if (!isAdmin(ctx.user.phone)) throw new AuthError('Not found.', 404)
}

const n = (v: unknown) => Number(v ?? 0)
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null)

/** Everything the dashboard shows, for the last `days` days (retention and churn use fixed windows). */
export async function metrics(days = 30, now = new Date()) {
  const [u] = await q<Record<string, unknown>>(
    `SELECT count(*) FILTER (WHERE status <> 'deleted') AS people,
            count(*) FILTER (WHERE status = 'active') AS admitted,
            count(*) FILTER (WHERE status = 'waitlist') AS waitlist,
            count(*) FILTER (WHERE status = 'deleted') AS deleted,
            count(*) FILTER (WHERE status <> 'deleted' AND created_at > $1::timestamptz - interval '7 days') AS new7,
            count(*) FILTER (WHERE status <> 'deleted' AND name IS NOT NULL AND email IS NOT NULL) AS with_profile,
            count(*) FILTER (WHERE status <> 'deleted' AND app_installed_at IS NOT NULL) AS installed,
            count(*) FILTER (WHERE status <> 'deleted' AND app_installed_at > $1::timestamptz - $2::int * interval '1 day') AS installed_recently
     FROM users`,
    [now, days],
  )
  // A person is active on a day they wrote to their Impulse (any channel).
  const active = async (interval: string) =>
    n((await q<{ c: number }>(`SELECT count(DISTINCT user_id) AS c FROM messages WHERE direction = 'in' AND user_id IS NOT NULL AND created_at > $1::timestamptz - $2::interval`, [now, interval]))[0]?.c)
  const [dau, wau, mau] = [await active('1 day'), await active('7 days'), await active('30 days')]
  // Churn: of the people active in the 30 days before the last 30, how many wrote nothing in the last 30.
  const [ch] = await q<{ before: number; lost: number }>(
    `WITH prev AS (SELECT DISTINCT user_id FROM messages WHERE direction = 'in' AND user_id IS NOT NULL AND created_at > $1::timestamptz - interval '60 days' AND created_at <= $1::timestamptz - interval '30 days'),
          cur AS (SELECT DISTINCT user_id FROM messages WHERE direction = 'in' AND user_id IS NOT NULL AND created_at > $1::timestamptz - interval '30 days')
     SELECT (SELECT count(*) FROM prev) AS before, (SELECT count(*) FROM prev p WHERE NOT EXISTS (SELECT 1 FROM cur c WHERE c.user_id = p.user_id)) AS lost`,
    [now],
  )
  // Adoption funnel, over everyone who ever signed up (not deleted).
  const [f] = await q<Record<string, unknown>>(
    `SELECT (SELECT count(*) FROM users WHERE status <> 'deleted') AS signed_up,
            (SELECT count(*) FROM users WHERE status <> 'deleted' AND name IS NOT NULL AND email IS NOT NULL) AS profile,
            (SELECT count(*) FROM users WHERE status = 'active') AS admitted,
            (SELECT count(DISTINCT m.user_id) FROM messages m JOIN users x ON x.id = m.user_id WHERE m.direction = 'in' AND x.status = 'active') AS messaged,
            (SELECT count(DISTINCT t.user_id) FROM tasks t JOIN users x ON x.id = t.user_id WHERE x.status = 'active') AS tasked,
            (SELECT count(DISTINCT t.user_id) FROM tasks t JOIN users x ON x.id = t.user_id WHERE x.status = 'active' AND t.status = 'done') AS task_done,
            (SELECT count(DISTINCT c.user_id) FROM connectors c JOIN users x ON x.id = c.user_id WHERE x.status = 'active') AS connected`,
  )
  // Day by day: who was active, who signed up, messages, tasks, model spend.
  const daily = await q<Record<string, unknown>>(
    `WITH d AS (SELECT generate_series(date_trunc('day', $1::timestamptz) - ($2::int - 1) * interval '1 day', date_trunc('day', $1::timestamptz), interval '1 day') AS day)
     SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
            (SELECT count(DISTINCT user_id) FROM messages WHERE direction = 'in' AND user_id IS NOT NULL AND created_at >= d.day AND created_at < d.day + interval '1 day') AS active,
            (SELECT count(*) FROM users WHERE status <> 'deleted' AND created_at >= d.day AND created_at < d.day + interval '1 day') AS signups,
            (SELECT count(*) FROM messages WHERE direction = 'in' AND user_id IS NOT NULL AND created_at >= d.day AND created_at < d.day + interval '1 day') AS messages,
            (SELECT count(*) FROM tasks WHERE created_at >= d.day AND created_at < d.day + interval '1 day') AS tasks,
            (SELECT coalesce(sum(usd), 0) FROM spend WHERE created_at >= d.day AND created_at < d.day + interval '1 day')
              + (SELECT coalesce(sum(usd), 0) FROM spend_days WHERE day = d.day::date) AS usd
     FROM d ORDER BY d.day`,
    [now, days],
  )
  // Retention by sign-up week: of the people who joined that week, how many wrote in each later week.
  const cohort = await q<{ cohort: string; size: number; week: number; active: number }>(
    `WITH c AS (SELECT id, date_trunc('week', created_at) AS wk FROM users WHERE status <> 'deleted' AND created_at > $1::timestamptz - interval '8 weeks'),
          a AS (SELECT DISTINCT m.user_id, date_trunc('week', m.created_at) AS wk FROM messages m WHERE m.direction = 'in' AND m.user_id IS NOT NULL)
     SELECT to_char(c.wk, 'YYYY-MM-DD') AS cohort, (SELECT count(*) FROM c c2 WHERE c2.wk = c.wk) AS size,
            (extract(epoch FROM a.wk - c.wk) / 604800)::int AS week, count(DISTINCT c.id) AS active
     FROM c JOIN a ON a.user_id = c.id AND a.wk >= c.wk GROUP BY c.wk, a.wk ORDER BY c.wk, a.wk`,
    [now],
  )
  const cohorts: Array<{ cohort: string; size: number; weeks: Array<number | null> }> = []
  for (const r of cohort) {
    let row = cohorts.find((x) => x.cohort === r.cohort)
    if (!row) cohorts.push((row = { cohort: r.cohort, size: n(r.size), weeks: [] }))
    row.weeks[n(r.week)] = pct(n(r.active), n(r.size))
  }
  for (const c of cohorts) c.weeks = Array.from(c.weeks, (v) => v ?? 0)
  const [t] = await q<Record<string, unknown>>(
    `SELECT count(*) AS started, count(*) FILTER (WHERE status = 'done') AS done, count(*) FILTER (WHERE status = 'failed') AS failed,
            count(*) FILTER (WHERE status IN ('running', 'queued', 'waiting_on_user')) AS open
     FROM tasks WHERE created_at > $1::timestamptz - $2::int * interval '1 day'`,
    [now, days],
  )
  const channels = await q<{ channel: string; people: number; messages: number }>(
    `SELECT channel, count(DISTINCT user_id) AS people, count(*) AS messages FROM messages
     WHERE direction = 'in' AND user_id IS NOT NULL AND created_at > $1::timestamptz - $2::int * interval '1 day' GROUP BY channel ORDER BY count(*) DESC`,
    [now, days],
  )
  // Spend older than 30 days is kept as day totals (retention.ts): the whole days after the window's first count.
  const [sp] = await q<{ usd: number }>(
    `SELECT (SELECT coalesce(sum(usd), 0) FROM spend WHERE created_at > $1::timestamptz - $2::int * interval '1 day')
            + (SELECT coalesce(sum(usd), 0) FROM spend_days WHERE day > ($1::timestamptz - $2::int * interval '1 day')::date) AS usd`,
    [now, days],
  )
  // Messages the agent started on its own (check-ins, reminders, nudges) and how many got a reply within a day.
  const [pr] = await q<{ sent: number; answered: number }>(
    `SELECT count(*) AS sent, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM messages i WHERE i.user_id = o.user_id AND i.direction = 'in' AND i.created_at > o.created_at AND i.created_at < o.created_at + interval '1 day')) AS answered
     FROM messages o WHERE o.direction = 'out' AND o.meta->>'origin' IN ('checkin', 'reminder', 'nudge', 'finding', 'brief') AND o.created_at > $1::timestamptz - $2::int * interval '1 day'`,
    [now, days],
  )
  const [inv] = await q<{ used: number; codes: number }>(`SELECT coalesce(sum(used), 0) AS used, count(*) AS codes FROM invites`)
  // Which accounts people have connected (Google, Outlook, Slack, ...), among people with access.
  const conn = await q<{ provider: string; people: number }>(
    `SELECT c.provider, count(DISTINCT c.user_id) AS people FROM connectors c JOIN users x ON x.id = c.user_id WHERE x.status = 'active' GROUP BY c.provider ORDER BY count(DISTINCT c.user_id) DESC`,
  )
  const admitted = n(u?.admitted)
  const messaged = n(f?.messaged)
  // The last reading of every limit Impulse depends on (capacity.ts), fullest first.
  const capacity = await q<{ name: string; level: string; used: number | null; limit: number | null; unit: string | null; note: string | null; read_at: Date }>(
    `SELECT name, level, used, "limit", unit, note, read_at FROM capacity ORDER BY CASE level WHEN 'critical' THEN 0 WHEN 'warn' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END, coalesce(used / nullif("limit", 0), 0) DESC`,
  )
  return {
    asOf: now.toISOString(),
    days,
    capacity: capacity.map((c) => ({ name: c.name, level: c.level, used: c.used, limit: c.limit, unit: c.unit, note: c.note, readAt: c.read_at.toISOString() })),
    people: { total: n(u?.people), admitted, waitlist: n(u?.waitlist), deleted: n(u?.deleted), newThisWeek: n(u?.new7) },
    active: { day: dau, week: wau, month: mau, stickiness: pct(dau, mau) },
    // Adoption: of the people let in, how many have actually used it.
    adoption: { rate: pct(messaged, admitted), usedATask: pct(n(f?.tasked), admitted), connectedAnAccount: pct(n(f?.connected), admitted) },
    churn: { rate: pct(n(ch?.lost), n(ch?.before)), activeBefore: n(ch?.before), lost: n(ch?.lost) },
    funnel: [
      // Each step is a subset of the one before, so the bars only ever shrink.
      { step: 'Signed up', people: n(f?.signed_up) },
      { step: 'Given access', people: admitted },
      { step: 'Sent a message', people: messaged },
      { step: 'Started a task', people: n(f?.tasked) },
      { step: 'Had a task finish', people: n(f?.task_done) },
    ],
    profileFinished: pct(n(f?.profile), n(f?.signed_up)),
    daily: daily.map((d) => ({ day: String(d.day), active: n(d.active), signups: n(d.signups), messages: n(d.messages), tasks: n(d.tasks), usd: Math.round(n(d.usd) * 100) / 100 })),
    cohorts,
    tasks: { started: n(t?.started), done: n(t?.done), failed: n(t?.failed), open: n(t?.open), successRate: pct(n(t?.done), n(t?.done) + n(t?.failed)) },
    channels: channels.map((c) => ({ channel: c.channel, people: n(c.people), messages: n(c.messages) })),
    spend: { usd: Math.round(n(sp?.usd) * 100) / 100, perActivePerson: mau ? Math.round((n(sp?.usd) / mau) * 100) / 100 : null },
    proactive: { sent: n(pr?.sent), answeredWithinADay: pct(n(pr?.answered), n(pr?.sent)) },
    invites: { used: n(inv?.used) },
    // Installed on a phone's home screen (opened as the app for the first time), recorded since 2026-12-01.
    installedApp: { people: n(u?.installed), share: pct(n(u?.installed), admitted), inPeriod: n(u?.installed_recently) },
    connectors: conn.map((c) => ({ provider: c.provider, people: n(c.people), share: pct(n(c.people), admitted) })),
  }
}

export type Metrics = Awaited<ReturnType<typeof metrics>>

route('GET', '/api/admin/metrics', async (_req, res, ctx) => {
  admin(ctx)
  const days = Math.min(180, Math.max(7, Number(ctx.url.searchParams.get('days') ?? 30) || 30))
  json(res, 200, await metrics(days))
})

// How Impulse is running now, from the copy that answers (metrics.ts, the same figures /metrics shows).
route('GET', '/api/admin/health', async (_req, res, ctx) => {
  admin(ctx)
  const { health } = await import('../metrics.ts')
  json(res, 200, await health())
})

// ---- One person at a time ---------------------------------------------------

/** "+12025550142" -> "+12 ••••• 142": enough to recognise someone, not enough to copy. */
export function maskPhone(phone: string): string {
  const d = phone.replace(/[^\d+]/g, '')
  return d.length >= 8 ? `${d.slice(0, 3)} ••••• ${d.slice(-3)}` : '•••'
}

/** Everyone, newest activity first, with a few figures each. No message text. */
export async function people(search = '', now = new Date()) {
  const rows = await q<Record<string, unknown>>(
    `SELECT u.id, u.name, u.phone, u.status, u.country, u.home_channel, u.created_at,
            (SELECT max(m.created_at) FROM messages m WHERE m.user_id = u.id AND m.direction = 'in' AND m.created_at <= $1::timestamptz) AS last_user_msg_at,
            (SELECT count(*) FROM messages m WHERE m.user_id = u.id AND m.direction = 'in' AND m.created_at > $1::timestamptz - interval '30 days') AS msgs30,
            (SELECT count(DISTINCT date_trunc('day', m.created_at)) FROM messages m WHERE m.user_id = u.id AND m.direction = 'in' AND m.created_at > $1::timestamptz - interval '30 days') AS days30,
            (SELECT count(*) FROM tasks t WHERE t.user_id = u.id) AS tasks,
            (SELECT count(*) FROM connectors c WHERE c.user_id = u.id) AS connectors,
            (SELECT coalesce(sum(usd), 0) FROM spend s WHERE s.user_id = u.id AND s.created_at > $1::timestamptz - interval '30 days') AS usd30
     FROM users u WHERE u.status <> 'deleted' AND ($2 = '' OR u.name ILIKE '%' || $2 || '%' OR u.phone LIKE '%' || $2 || '%')
     ORDER BY last_user_msg_at DESC NULLS LAST, u.created_at DESC LIMIT 200`,
    [now, search.trim()],
  )
  return rows.map((r) => ({
    id: String(r.id), name: (r.name as string | null) ?? null, phone: maskPhone(String(r.phone)), status: String(r.status), country: (r.country as string | null) ?? null,
    channel: (r.home_channel as string | null) ?? null, joined: new Date(r.created_at as string).toISOString(), lastActive: r.last_user_msg_at ? new Date(r.last_user_msg_at as string).toISOString() : null,
    messages30: n(r.msgs30), activeDays30: n(r.days30), tasks: n(r.tasks), connectors: n(r.connectors), usd30: Math.round(n(r.usd30) * 100) / 100,
  }))
}

/** One person's use of the product over the last `days` days. Counts and dates only, never message text. */
export async function person(id: string, days = 30, now = new Date()) {
  const [u] = await q<Record<string, unknown>>(`SELECT id, name, phone, status, country, time_zone, language, home_channel, created_at, invited_by, app_installed_at, (SELECT max(created_at) FROM messages m WHERE m.user_id = users.id AND m.direction = 'in') AS last_user_msg_at FROM users WHERE id = $1 AND status <> 'deleted'`, [id])
  if (!u) return undefined
  const daily = await q<Record<string, unknown>>(
    `WITH d AS (SELECT generate_series(date_trunc('day', $2::timestamptz) - ($3::int - 1) * interval '1 day', date_trunc('day', $2::timestamptz), interval '1 day') AS day)
     SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
            (SELECT count(*) FROM messages WHERE user_id = $1 AND direction = 'in' AND created_at >= d.day AND created_at < d.day + interval '1 day') AS sent,
            (SELECT count(*) FROM messages WHERE user_id = $1 AND direction = 'out' AND created_at >= d.day AND created_at < d.day + interval '1 day') AS received,
            (SELECT coalesce(sum(usd), 0) FROM spend WHERE user_id = $1 AND created_at >= d.day AND created_at < d.day + interval '1 day')
              + (SELECT coalesce(sum(usd), 0) FROM spend_days WHERE user_id = $1 AND day = d.day::date) AS usd
     FROM d ORDER BY d.day`,
    [id, now, days],
  )
  const [tot] = await q<Record<string, unknown>>(
    `SELECT (SELECT count(*) FROM messages WHERE user_id = $1 AND direction = 'in') AS sent,
            (SELECT count(*) FROM messages WHERE user_id = $1 AND direction = 'out') AS received,
            (SELECT count(DISTINCT date_trunc('day', created_at)) FROM messages WHERE user_id = $1 AND direction = 'in') AS active_days,
            (SELECT min(created_at) FROM messages WHERE user_id = $1 AND direction = 'in') AS first_msg,
            (SELECT count(*) FROM tasks WHERE user_id = $1) AS tasks,
            (SELECT count(*) FROM tasks WHERE user_id = $1 AND status = 'done') AS tasks_done,
            (SELECT count(*) FROM tasks WHERE user_id = $1 AND status = 'failed') AS tasks_failed,
            (SELECT coalesce(sum(usd), 0) FROM spend WHERE user_id = $1) + (SELECT coalesce(sum(usd), 0) FROM spend_days WHERE user_id = $1) AS usd,
            (SELECT count(*) FROM memory_notes WHERE user_id = $1 AND kind NOT IN ('observation', 'howto')) AS memories,
            (SELECT count(*) FROM schedules WHERE user_id = $1 AND active) AS schedules,
            (SELECT count(*) FROM messages o WHERE o.user_id = $1 AND o.direction = 'out' AND o.meta->>'origin' IN ('checkin', 'reminder', 'nudge', 'finding', 'brief')) AS proactive,
            (SELECT count(*) FROM messages o WHERE o.user_id = $1 AND o.direction = 'out' AND o.meta->>'origin' IN ('checkin', 'reminder', 'nudge', 'finding', 'brief')
               AND EXISTS (SELECT 1 FROM messages i WHERE i.user_id = o.user_id AND i.direction = 'in' AND i.created_at > o.created_at AND i.created_at < o.created_at + interval '1 day')) AS proactive_answered`,
    [id],
  )
  const channels = await q<{ channel: string; messages: number }>(`SELECT channel, count(*) AS messages FROM messages WHERE user_id = $1 AND direction = 'in' GROUP BY channel ORDER BY count(*) DESC`, [id])
  const linked = await q<{ channel: string }>(`SELECT DISTINCT channel FROM identities WHERE user_id = $1 ORDER BY channel`, [id])
  const connectors = await q<{ provider: string; created_at: string }>(`SELECT provider, created_at FROM connectors WHERE user_id = $1 ORDER BY created_at`, [id])
  return {
    id: String(u.id), name: (u.name as string | null) ?? null, phone: maskPhone(String(u.phone)), status: String(u.status), country: (u.country as string | null) ?? null,
    timeZone: (u.time_zone as string | null) ?? null, language: (u.language as string | null) ?? null, channel: (u.home_channel as string | null) ?? null,
    joined: new Date(u.created_at as string).toISOString(), lastActive: u.last_user_msg_at ? new Date(u.last_user_msg_at as string).toISOString() : null,
    firstMessage: tot?.first_msg ? new Date(tot.first_msg as string).toISOString() : null, cameByInvite: !!u.invited_by,
    installedApp: u.app_installed_at ? new Date(u.app_installed_at as string).toISOString() : null,
    totals: {
      sent: n(tot?.sent), received: n(tot?.received), activeDays: n(tot?.active_days), tasks: n(tot?.tasks), tasksDone: n(tot?.tasks_done), tasksFailed: n(tot?.tasks_failed),
      usd: Math.round(n(tot?.usd) * 100) / 100, memories: n(tot?.memories), schedules: n(tot?.schedules), proactive: n(tot?.proactive), proactiveAnswered: pct(n(tot?.proactive_answered), n(tot?.proactive)),
    },
    days,
    daily: daily.map((d) => ({ day: String(d.day), sent: n(d.sent), received: n(d.received), usd: Math.round(n(d.usd) * 100) / 100 })),
    channels: channels.map((c) => ({ channel: c.channel, messages: n(c.messages) })),
    linked: linked.map((l) => l.channel),
    connectors: connectors.map((c) => ({ provider: c.provider, since: new Date(c.created_at).toISOString() })),
  }
}

route('GET', '/api/admin/people', async (_req, res, ctx) => {
  admin(ctx)
  json(res, 200, { people: await people(ctx.url.searchParams.get('q') ?? '') })
})

route('GET', '/api/admin/people/:id', async (_req, res, ctx) => {
  admin(ctx)
  const days = Math.min(180, Math.max(7, Number(ctx.url.searchParams.get('days') ?? 30) || 30))
  const p = await person(ctx.params.id!, days)
  if (!p) throw new AuthError('Not found.', 404)
  json(res, 200, p)
})

// What Impulse has learned from what went wrong (improve/lessons.ts): each lesson with how many people back it and how
// its tasks went. Never the cases themselves, which stay out of every screen.
route('GET', '/api/admin/lessons', async (_req, res, ctx) => {
  admin(ctx)
  const { listLessons } = await import('../improve/lessons.ts')
  json(res, 200, { lessons: await listLessons() })
})

route('POST', '/api/admin/lessons/:id', async (_req, res, ctx) => {
  admin(ctx)
  const status = body<{ status?: string }>(ctx).status
  if (status !== 'active' && status !== 'retired') throw new AuthError('Say active or retired.', 400)
  const { setLesson } = await import('../improve/lessons.ts')
  if (!(await setLesson(ctx.params.id!, status))) throw new AuthError('Not found.', 404)
  json(res, 200, { ok: true })
})

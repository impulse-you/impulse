// Times every database query that runs per message, per turn, per model call or per pass of a loop, against a
// database filled to a realistic size. Never point this at production: it only runs on a database whose name
// contains impulse_load, and --fill empties it first.
//
//   createdb impulse_load_x && DATABASE_URL=<.../impulse_load_x> npm run db:migrate
//   LOAD_DATABASE_URL=<.../impulse_load_x> node --env-file=.env scripts/load/hot-paths.ts --fill --scale=1
//   LOAD_DATABASE_URL=<.../impulse_load_x> node --env-file=.env scripts/load/hot-paths.ts [--explain]
//
// --scale=1 is 100,000 people with 10 million model calls (spend) and 10 million events between them, 5 million
// messages, and the rest in proportion, spread over 120 days so retention has something to find. Who did what is
// skewed (random() cubed), so a few people carry very long histories, as the heaviest real ones do: a query that
// reads a person's whole history shows up on them (u1, u2, ...) even when it looks fine on a typical person.
// --explain prints the plan of every statement one turn's context load runs, with what each read and threw away.
import { performance } from 'node:perf_hooks'
const url = process.env.LOAD_DATABASE_URL
if (!url || !/impulse_load/.test(url)) throw new Error('set LOAD_DATABASE_URL to a database whose name contains impulse_load')
process.env.DATABASE_URL = url
delete process.env.IMPULSE_SPEND_LEDGER // the spend cap must read the database here, not a file
process.env.IMPULSE_SPEND_CACHE_MS = '0' // time the queries themselves; the kept totals are timed on their own below
const arg = (name: string) => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))
const scale = Number(arg('scale')?.split('=')[1] ?? 1)
const { q, closeDb, db } = await import('../../src/db/pool.ts')
const repo = await import('../../src/db/repo.ts')
const usage = await import('../../src/agent/usage.ts')
const claude = await import('../../src/agent/claude.ts') as Record<string, unknown>

const P = Math.round(100_000 * scale)
const n = (x: number) => Math.round(x * scale)
/** A person, most often one of the heavy few. */
const skewed = `'u' || (1 + floor(${P} * power(random(), 3)))::int`
/** A moment in the last `days` days, evenly spread. */
const within = (days: number) => `now() - random() * interval '${days} days'`

async function fill() {
  const t0 = performance.now()
  const step = async (what: string, sql: string) => {
    const s = performance.now()
    await q(sql)
    console.log(`  ${what.padEnd(28)} ${((performance.now() - s) / 1000).toFixed(1)} s`)
  }
  console.log(`filling for ${P.toLocaleString()} people (scale ${scale})`)
  const tables = (await q<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).map((r) => `"${r.tablename}"`)
  await q(`TRUNCATE ${tables.join(', ')} CASCADE`)
  await step('users', `insert into users (id, phone, name, country, time_zone, status, home_channel, agent_email, created_at, last_user_msg_at, last_agent_msg_at, initiative_at)
    select 'u' || g, '+9' || lpad(g::text, 11, '0'), 'Person ' || g, case when g % 10 < 7 then 'IN' else 'US' end,
      case when g % 10 < 7 then 'Asia/Kolkata' else 'America/New_York' end, 'active', case when g % 3 = 0 then 'telegram' else 'whatsapp' end,
      'a' || g || '@mail.impulse.you', ${within(200)}, ${within(10)}, ${within(10)}, ${within(2)}
    from generate_series(1, ${P}) g`)
  await step('identities', `insert into identities (id, user_id, channel, external_id, created_at)
    select 'i' || g, 'u' || g, 'whatsapp', '+9' || lpad(g::text, 11, '0'), now() from generate_series(1, ${P}) g
    union all select 'ia' || g, 'u' || g, 'app', 'app-' || g, now() from generate_series(1, ${P}, 4) g`)
  await step('messages', `insert into messages (id, user_id, channel, direction, provider_id, kind, body, meta, created_at)
    select 'm' || g, ${skewed}, (array['whatsapp','whatsapp','whatsapp','telegram','app','email'])[1 + floor(random() * 6)::int],
      case when random() < 0.5 then 'in' else 'out' end, 'wamid.' || g, case when random() < 0.01 then 'location' else 'text' end,
      'message ' || g || ' with some ordinary length text to look like a real chat message', '{}', ${within(120)}
    from generate_series(1, ${n(5_000_000)}) g`)
  await step('spend', `insert into spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd, created_at)
    select 's' || g, case when random() < 0.02 then null else ${skewed} end, 'claude-haiku-5-5', (array['turn','decide','initiative_check','image'])[1 + floor(random() * 4)::int],
      1000, 200, 5000, 0, random() * 0.02, ${within(120)}
    from generate_series(1, ${n(10_000_000)}) g`)
  await step('events', `insert into events (id, user_id, kind, payload, created_at, consumed_at)
    select 'e' || g, ${skewed}, k, '{"text":"hi"}', c, case when random() < 0.999 then c + interval '5 seconds' end
    from (select g, (array['message','message','initiative_check','initiative_check','initiative_check','agent_message','task_done','initiative'])[1 + floor(random() * 8)::int] k, ${within(150)} c
          from generate_series(1, ${n(10_000_000)}) g) x`)
  await step('questions', `insert into questions (id, user_id, message_id, thread_key, text, kind, answer, created_at)
    select 'q' || g, ${skewed}, 'm' || g, 'whatsapp:' || g, 'Shall I go ahead?', 'confirm', case when random() < 0.3 then null else random() < 0.8 end, ${within(120)}
    from generate_series(1, ${n(1_000_000)}) g`)
  await step('memory_notes', `insert into memory_notes (id, user_id, kind, subject, text, created_at, updated_at)
    select 'n' || g, ${skewed}, (array['fact','preference','observation','rule'])[1 + floor(random() * 4)::int], 'subject ' || (g % 50), 'something worth remembering ' || g, c, c
    from (select g, ${within(120)} c from generate_series(1, ${n(1_000_000)}) g) x`)
  await step('tasks', `insert into tasks (id, user_id, title, status, channel, created_at, updated_at)
    select 't' || g, ${skewed}, 'Order something', (array['done','done','done','failed','running','waiting_on_user'])[1 + floor(random() * 6)::int], 'whatsapp', c, c
    from (select g, ${within(120)} c from generate_series(1, ${n(300_000)}) g) x`)
  await step('schedules', `insert into schedules (id, user_id, kind, title, cron, next_run_at, payload, active, created_at)
    select 'sc' || g, ${skewed}, 'reminder', 'Water the plants', '0 9 * * *', now() + random() * interval '7 days', '{}', random() < 0.7, ${within(120)}
    from generate_series(1, ${n(200_000)}) g`)
  await step('pages', `insert into pages (id, user_id, title, r2_key, created_at, updated_at)
    select 'p' || g, ${skewed}, 'A page', 'pages/' || g, c, c from (select g, ${within(120)} c from generate_series(1, ${n(200_000)}) g) x`)
  await step('calls', `insert into calls (id, user_id, medium, direction, peer, status, started_at, ended_at)
    select 'c' || g, ${skewed}, 'phone', 'out', '+100000000', 'done', c, c + interval '3 minutes' from (select g, ${within(120)} c from generate_series(1, ${n(200_000)}) g) x`)
  await step('open_loops', `insert into open_loops (id, user_id, about, need, opened_at, closed_at)
    select 'l' || g, ${skewed}, 'an order', 'the address', c, case when random() < 0.9 then c + interval '1 hour' end from (select g, ${within(30)} c from generate_series(1, ${n(100_000)}) g) x`)
  await step('jobs (done)', `insert into jobs (id, kind, user_id, payload, run_at, attempts, done_at, created_at)
    select 'j' || g, 'agent_turn', ${skewed}, '{}', c, 1, c + interval '20 seconds', c from (select g, ${within(30)} c from generate_series(1, ${n(3_000_000)}) g) x`)
  await step('jobs (waiting)', `insert into jobs (id, kind, user_id, payload, run_at, attempts, created_at)
    select 'jw' || g, 'agent_turn', 'u' || (1 + (g * 31) % ${P}), '{}', now() - interval '3 seconds', 0, now() from generate_series(1, ${Math.max(100, n(3_000))}) g`)
  await step('seen_events', `insert into seen_events (id, seen_at) select 'whatsapp:wamid.' || g, ${within(60)} from generate_series(1, ${n(3_000_000)}) g`)
  await step('group_members', `insert into group_members (group_id, external_id, user_id, joined_at)
    select 'g' || (g % ${Math.max(1, n(50_000))}), 'x' || g, case when random() < 0.8 then ${skewed} end, ${within(120)} from generate_series(1, ${n(200_000)}) g`)
  await step('secure_links', `insert into secure_links (id, user_id, purpose, expires_at, created_at)
    select 'sl' || g, ${skewed}, 'login', c + interval '1 day', c from (select g, ${within(120)} c from generate_series(1, ${n(500_000)}) g) x`)
  await step('connect_links', `insert into connect_links (token, user_id, created_at, revoked_at)
    select 'cl' || g, ${skewed}, c, case when random() < 0.7 then c + interval '1 day' end from (select g, ${within(120)} c from generate_series(1, ${n(150_000)}) g) x`)
  await step('analyze', 'analyze')
  const [size] = await q<{ s: string }>(`select pg_size_pretty(pg_database_size(current_database())) s`)
  console.log(`filled in ${((performance.now() - t0) / 60_000).toFixed(1)} min; database is ${size!.s}`)
}

const rows: Array<[string, number, number, string]> = []
async function time(name: string, f: () => Promise<unknown>, count = 20) {
  await f() // warm
  const t: number[] = []
  let note = ''
  for (let i = 0; i < count; i++) {
    const s = performance.now()
    const r = await f()
    t.push(performance.now() - s)
    if (i === 0) note = Array.isArray(r) ? `${r.length} rows` : typeof r === 'number' ? String(Math.round(r * 100) / 100) : r && typeof r === 'object' ? 'ok' : typeof r === 'string' ? `${r.length} chars` : String(r ?? '')
  }
  t.sort((a, b) => a - b)
  rows.push([name, t[Math.floor(count / 2)]!, t[Math.floor(count * 0.95)]!, note])
}

/** Every statement `f` sends, with its parameters, so each can be explained. */
async function capture(f: () => Promise<unknown>): Promise<Array<{ text: string; values: unknown[] }>> {
  const pg = (await import('pg')).default
  const seen: Array<{ text: string; values: unknown[] }> = []
  const orig = pg.Client.prototype.query
  pg.Client.prototype.query = function (this: unknown, ...a: unknown[]) {
    const c = a[0] as string | { text: string; values?: unknown[] }
    if (typeof c === 'string') seen.push({ text: c, values: (a[1] as unknown[]) ?? [] })
    else if (c && typeof c === 'object' && 'text' in c) seen.push({ text: c.text, values: c.values ?? (a[1] as unknown[]) ?? [] })
    return (orig as (...x: unknown[]) => unknown).apply(this, a)
  } as typeof orig
  try { await f() } finally { pg.Client.prototype.query = orig }
  return seen
}

async function explain(label: string, f: () => Promise<unknown>) {
  const stmts = await capture(f)
  console.log(`\n== ${label}: ${stmts.length} statements`)
  const c = await db().connect()
  try {
    for (const s of stmts) {
      if (!/^\s*(select|with)/i.test(s.text)) continue
      const plan = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${s.text}`, s.values)).rows[0]['QUERY PLAN'][0]
      const flags: string[] = []
      const walk = (p: Record<string, unknown>) => {
        const type = String(p['Node Type'])
        const removed = Number(p['Rows Removed by Filter'] ?? 0) + Number(p['Rows Removed by Index Recheck'] ?? 0)
        if (type === 'Seq Scan' && Number(p['Actual Rows'] ?? 0) + removed > 1000) flags.push(`seq scan on ${p['Relation Name']} (${removed} thrown away)`)
        if (removed > 1000) flags.push(`${type} on ${p['Relation Name'] ?? '?'} via ${p['Index Name'] ?? '-'} threw away ${removed}`)
        for (const k of (p.Plans as Array<Record<string, unknown>> | undefined) ?? []) walk(k)
      }
      walk(plan.Plan)
      const ms = Number(plan['Execution Time']).toFixed(2)
      const buf = Number(plan.Plan['Shared Hit Blocks'] ?? 0) + Number(plan.Plan['Shared Read Blocks'] ?? 0)
      console.log(`${flags.length ? '!!' : 'ok'} ${ms.padStart(8)} ms ${String(buf).padStart(7)} buf  ${s.text.replace(/\s+/g, ' ').slice(0, 150)}`)
      for (const fl of [...new Set(flags)]) console.log(`      ${fl}`)
    }
  } finally {
    c.release()
  }
}

if (arg('fill')) await fill()
const [{ people }] = await q<{ people: number }>(`select count(*)::int people from users`) as [{ people: number }]
const someone = () => `u${1 + Math.floor(Math.random() * people)}`
const heavy = 'u1'
const dayStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) }
const counts = await q<{ t: string; n: string }>(`select 'spend' t, count(*) n from spend union all select 'events', count(*) from events union all select 'messages', count(*) from messages union all select 'jobs', count(*) from jobs`)
console.log(`database: ${people.toLocaleString()} people, ${counts.map((c) => `${Number(c.n).toLocaleString()} ${c.t}`).join(', ')}`)

if (arg('explain')) {
  const { buildContext } = await import('../../src/agent/context.ts')
  for (const who of [heavy, someone()]) {
    const u = (await repo.users.byId(who))!
    await explain(`buildContext for ${who}`, () => buildContext(u, []))
    await explain(`per-turn reads for ${who}`, async () => {
      await usage.usage(u)
      await repo.events.pending(who)
      await repo.events.lastInitiative(who)
      await repo.messages.channelsByUse(who)
      await repo.questions.open(who)
    })
  }
  // A message coming in: who sent it, whether it answers a question, whether it was seen before.
  const sender = (await repo.users.byId(heavy))!
  await explain('an inbound message', async () => {
    await repo.identities.find('whatsapp', sender.phone)
    await repo.users.byId(heavy)
    await repo.pendingQuestions.find(`whatsapp:${sender.phone}`, 'wamid.1')
    await repo.pendingQuestions.findForUser!(heavy, 'wamid.1')
    await repo.messages.byProviderIdFor(heavy, 'wamid.1')
    await repo.messages.byProviderId('wamid.1')
    await repo.jobs.pending(heavy, 'agent_turn')
  })
  // A message going out: which app reaches them, how many unprompted ones today, a notice already sent.
  const { route } = await import('../../src/agent/outbox.ts')
  const { appReachable } = await import('../../src/gateway/adapters/app.ts')
  await explain('a send', async () => {
    await route(sender)
    await appReachable(heavy)
    await repo.messages.unpromptedSince(heavy, new Date(Date.now() - 2 * 86400_000))
    await repo.messages.hasNoticeToday(heavy, 'capacity', new Date())
    await repo.messages.lastInboundAt(heavy, 'whatsapp')
    await repo.messages.lastInboundChannel(heavy)
  })
  // The Chat screen, which asks every few seconds while it is open.
  const chat = await import('../../src/web/chat.ts')
  await explain('the Chat screen', async () => {
    await chat.history(heavy)
    await chat.busy(heavy)
  })
  // The leading copy's pass every 15 seconds and the check-in loop.
  const worker = await import('../../src/worker.ts')
  await explain("the leader's tick", async () => {
    await worker.fireSchedules()
    await worker.sendNudges()
    await worker.letGo()
    await repo.quietUsers(new Date(Date.now() - 4 * 3600_000), new Date(), 1000)
  })
  await explain('jobs.claim', () => repo.jobs.claim('load-copy'))
  // Per-person lookups that once read a whole table or a person's whole history: each has its own index (0049,
  // 0050). A plan here that reads more than a few pages means one was lost.
  const { unreadTotal } = await import('../../src/web/chatstate.ts')
  const { connectLink } = await import('../../src/people/people.ts')
  await explain('per-person lookups by index', async () => {
    await unreadTotal(heavy) // group_members_user_id
    await connectLink(heavy) // connect_links_user_id
    await q(`SELECT id FROM secure_links WHERE user_id = $1`, [heavy]) // secure_links_user_id (the erase)
    await repo.messages.lastNoticeAt(heavy, 'gave_up') // messages_user_notice
    await repo.messages.lastInboundAt(heavy, 'imessage') // messages_user_channel_direction
    await repo.messages.lastInboundProviderId(heavy, 'whatsapp') // messages_user_channel_direction
    await repo.messages.sentOn(heavy, 'imessage') // messages_user_channel_direction
    // A person's loops, closed ones included: the export's decisions (export/tables.ts), and the erase's delete,
    // here as the select of the same rows (explain runs what it is given).
    const { orm } = await import('../../src/db/pool.ts')
    const t = await import('../../src/db/schema.ts')
    const { eq } = await import('drizzle-orm')
    await orm().select().from(t.openLoops).where(eq(t.openLoops.userId, heavy)) // open_loops_user_id
    await q(`SELECT id FROM open_loops WHERE user_id = $1`, [heavy]) // open_loops_user_id (the erase)
    await q(`SELECT id FROM open_loops WHERE closed_at < now() - interval '365 days' LIMIT 5000`) // open_loops_closed (retention)
  })
  await closeDb()
  process.exit(0)
}

const { buildContext } = await import('../../src/agent/context.ts')
const { orm } = await import('../../src/db/pool.ts')
const t = await import('../../src/db/schema.ts')
const { and, eq, gte, inArray, desc } = await import('drizzle-orm')
/** The query a turn runs for links from the last two days (turn.ts), as it is written there. */
const lately = (userId: string) => orm().select({ id: t.events.id }).from(t.events)
  .where(and(eq(t.events.userId, userId), inArray(t.events.kind, ['message', 'group_request', 'agent_message']), gte(t.events.createdAt, new Date(Date.now() - 2 * 86400_000))))
  .orderBy(desc(t.events.createdAt)).limit(20)

await time("spend total since midnight (every model call's cap check)", () => repo.spend.total(dayStart()), 10)
if (typeof claude.checkCap === 'function') await time('checkCap (every model call)', () => (claude.checkCap as () => Promise<void>)(), 50)
await time('usedToday, a typical person (every turn)', () => usage.usedToday({ id: someone(), timeZone: 'Asia/Kolkata' }), 50)
await time('usedToday, the heaviest person (every turn)', () => usage.usedToday({ id: heavy, timeZone: 'Asia/Kolkata' }), 20)
// What a model call and a turn pay once each copy keeps the day's totals (src/agent/spent.ts), when it does.
const spent = await import('../../src/agent/spent.ts' as string).catch(() => undefined) as typeof import('../../src/agent/spent.ts') | undefined
if (spent) {
  process.env.IMPULSE_SPEND_CACHE_MS = '60000'
  await time("everyone's spend today, kept for a minute (every model call)", () => spent.everyoneSince(dayStart(), () => repo.spend.total(dayStart())), 50)
  await time('usedToday, kept for a minute (every turn after the first)', () => usage.usedToday({ id: heavy, timeZone: 'Asia/Kolkata' }), 50)
}
await time('channelsByUse, a typical person (every send)', () => repo.messages.channelsByUse(someone()), 50)
await time('channelsByUse, the heaviest person (every send)', () => repo.messages.channelsByUse(heavy), 20)
await time('questions.open, a typical person (every turn)', () => repo.questions.open(someone()), 50)
await time('questions.open, the heaviest person (every turn)', () => repo.questions.open(heavy), 20)
await time('events.pending (every turn)', () => repo.events.pending(someone()), 50)
await time('recent links, the heaviest person (every turn)', () => lately(heavy), 20)
await time('events.lastInitiative, the heaviest person', () => repo.events.lastInitiative(heavy), 20)
await time('messages.lastLocation, the heaviest person (every turn)', () => repo.messages.lastLocation(heavy), 20)
await time('messages.recent 40 (every turn)', () => repo.messages.recent(someone(), 40), 50)
await time('buildContext, a typical person (every turn)', async () => buildContext((await repo.users.byId(someone()))!, []), 10)
await time('buildContext, the heaviest person (every turn)', async () => buildContext((await repo.users.byId(heavy))!, []), 10)
await time('jobs.claim (every worker, every 250 ms)', () => repo.jobs.claim('load-copy'), 30)
await time('jobs.waiting (autoscaler)', () => repo.jobs.waiting(), 10)
const { sessionUser } = await import('../../src/web/auth.ts')
const { allow } = await import('../../src/safety/limits.ts')
const worker = await import('../../src/worker.ts')
await time('identities.find (who sent this webhook)', async () => repo.identities.find('whatsapp', ((await repo.users.byId(someone()))!).phone), 50)
await time('sessionUser (every signed-in request)', () => sessionUser('t'.repeat(40)), 50)
await time('limits allow (every sign-in code, API call)', () => allow(`load:${Math.random()}`, 10, 60_000), 50)
await time('tasks.needingNudge (leader)', () => repo.tasks.needingNudge(30 * 60_000), 10)
await time('loops.needingNudge (leader)', () => repo.loops.needingNudge(30 * 60_000), 10)
await time('quietUsers, one batch of 1000 (initiative)', () => repo.quietUsers(new Date(Date.now() - 4 * 3600_000), new Date(), 1000), 3)
const chatScreen = await import('../../src/web/chat.ts')
await time('Chat screen history, the heaviest person', () => chatScreen.history(heavy), 10)
await time('the question a quoted reply answers, the heaviest person (inbound)', () => repo.pendingQuestions.findForUser!(heavy, 'wamid.1'), 20)
await time('sendNudges, one pass (leader)', () => worker.sendNudges(), 3)
await time('letGo, one pass (leader)', () => worker.letGo(), 3)

if (arg('retention')) {
  // One batch of each rule, as the hourly pass takes them (this changes the database: run it last).
  const retention = await import('../../src/db/retention.ts' as string) as typeof import('../../src/db/retention.ts')
  const s0 = performance.now()
  const r = await retention.retentionPass({ batch: 5000, maxBatches: 1 })
  rows.push(['retention pass, one batch of 5,000 per rule', performance.now() - s0, performance.now() - s0, JSON.stringify(r)])
}

console.log('\nquery'.padEnd(64), 'median ms'.padStart(10), '  p95 ms', '  result')
for (const [name, ms, p95, note] of rows) console.log(name.padEnd(63), ms.toFixed(2).padStart(10), p95.toFixed(2).padStart(8), ' ', note)
await closeDb()

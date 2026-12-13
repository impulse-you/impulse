// The morning brief (R9.1), as Instinct sends it: "Good morning. Your chat with Prateek is at 6." then one to three things, each with its link, what is known and when, what Impulse suggests and why, and what it
// will do once started; a doc already made where one helps (the owner's recording, 2026-12-13).
//
// Prepared overnight at the batch price (decideLater), since nobody waits on it, from what is already known: the
// calendar's live copy, deadlines planned from mail, what was noticed in mail, open and suggested tasks, docs made this
// week. Nothing is read from an account for it. Its answer is made into docs and suggested tasks, and kept as one row
// a person a day (briefs), so a job run twice makes one brief. A read the brief cannot do from what it has (a file, a
// whole mail) becomes work Impulse begins on its own at the brief's own hour, never at night, and only reads and drafts.
// At the person's 08:00 the morning pass wakes Impulse to say it, once; a brief whose answer comes after 11:00 is let go.
//
// It is not a daily newsletter: most mornings say nothing (the owner, 2026-12-13, "we can't spam the user"). It is asked
// only when something could need them (an event ahead, a deadline, work waiting on them, news from their mail since
// yesterday), sent only with an item resting on something known, and stopped after two in a row go unanswered until
// they use Impulse again. A light or empty day is never a reason to write.
import { createHash } from 'node:crypto'
import { config } from '../config.ts'
import { decideLater } from '../agent/claude.ts'
import { q, tx } from '../db/pool.ts'
import { briefClaim, events, jobs, memory, schedules, tasks, TIMELY, users, type User } from '../db/repo.ts'
import { drain, inParallel } from '../passes.ts'
import { queueOrRun } from '../runnow.ts'
import { mayRaise, prefsOf } from '../agent/pace.ts'
import { localDay } from '../agent/policy.ts'
import { ON_ITS_OWN, ON_ITS_OWN_RULES } from '../agent/policy.ts'
import { todayLines } from '../agent/today.ts'
import { pages } from '../pages/pages.ts'
import { taskLink } from '../agent/taskview.ts'
import { nextRun } from '../schedule/cron.ts'
import { healthDetail, identifying, notForLockScreen } from '../memory/sensitive.ts'
import { allow, windows } from '../safety/limits.ts'
import { OWN_WORK_A_DAY } from '../agent/tools.ts'
import { Counter } from '../metrics.ts'
import { alertOwner } from '../safety/alerts.ts'
import { SOURCE_KINDS } from '../../shared/doc.ts'

export const BRIEF_MAX_ITEMS = 3
/** The hour the brief goes, by their clock: the first after the quiet hours (agent/policy.ts QUIET_UNTIL). */
export const BRIEF_AT = '0 8 * * *'
/** How late an answer may still be sent: after this many hours past 08:00 the morning is over. */
export const BRIEF_LATE_HOURS = 3

export const briefsTotal = new Counter('impulse_briefs_total', 'Morning briefs, by what happened: asked (sent to the batch), unchanged (nothing new since yesterday, not asked), empty (nothing that could need them), ignored (the last two went unanswered), off (their pace turns it off), made, sent, late (its answer came after the morning) and failed.')

/** How many people one claim of each pass takes: the passes go on claiming while a batch comes back full. */
export const BRIEF_BATCH = 2_000

/**
 * The overnight pass: people whose brief is to be prepared now, each queued as its own job, batch after batch until
 * everyone due is taken or the pass's budget is spent (the next pass, minutes later, takes the rest well inside the
 * night's four hours).
 */
export async function queueBriefs(now = new Date(), batch = BRIEF_BATCH): Promise<number> {
  return (await drain('briefs-overnight', async (limit) => {
    const { taken, people } = await briefClaim(now, limit)
    await inParallel(people, 20, async (p) => void (await queueOrRun('brief_prepare', p.id, { at: now.getTime() }, { id: `brief_prepare:${p.id}:${localDay(now, p.timeZone)}` })))
    return { taken, queued: people.length }
  }, batch)).queued
}

/** The services they could connect and have not: a brief may name one of them as its tool of the day. */
async function unconnected(userId: string): Promise<Array<{ id: string; name: string; description: string }>> {
  const { catalog } = await import('../connect/catalog.ts')
  const { connectedProviders } = await import('../connect/oauth.ts')
  const have = await connectedProviders(userId)
  return catalog().filter((c) => c.available && !c.beta && !have.has(c.id)).map((c) => ({ id: c.id, name: c.name, description: c.description }))
}

/** What the brief is prepared from, as lines for the model, with ids it may name back. */
async function inputsOf(u: User, now: Date): Promise<{ text: string; known: boolean; events: Set<string>; deadlines: Set<string> }> {
  const ahead = await todayLines(u, now, 36)
  const soon = new Date(now.getTime() + 36 * 3600_000)
  const deadlines = (await schedules.active(u.id, 30)).filter((s) => s.kind === 'anticipate' && s.nextRunAt && s.nextRunAt <= soon)
  const noticed = await memory.observations(u.id, 30)
  const open = await tasks.open(u.id)
  const suggested = await tasks.suggested(u.id)
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: u.timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now)
  const text = [
    `Today is ${local}. Their name is ${u.name?.trim().split(/\s+/)[0] ?? 'unknown'}.`,
    `Their calendar, the next 36 hours:\n${ahead.calendar.join('\n') || '(nothing, or no calendar connected)'}`,
    `Deadlines planned from their mail:\n${deadlines.map((s) => `- [schedule ${s.id}] ${s.title}`).join('\n') || '(none)'}`,
    `What was noticed in their mail and accounts (newest first):\n${noticed.map((n) => `- ${n.text}${n.source ? ` (${n.source}, ${n.updatedAt.toISOString().slice(0, 10)})` : ''}`).join('\n') || '(nothing)'}`,
    `Work under way:\n${open.map((t) => `- "${t.title}": ${t.status}${t.waitingFor ? `, waiting for ${t.waitingFor}` : ''}`).join('\n') || '(none)'}`,
    `Tasks already suggested, not started:\n${suggested.map((t) => `- "${t.title}"`).join('\n') || '(none)'}`,
    `Docs already made this week:\n${ahead.docs.join('\n') || '(none)'}`,
    `Services they have not connected:\n${(await unconnected(u.id)).map((c) => `- ${c.id}: ${c.name} (${c.description})`).join('\n') || '(none)'}`,
  ].join('\n\n')
  // What could need them this morning. Mail noticed before yesterday was already weighed by an earlier brief, so only
  // what is new since counts; an empty calendar with nothing else is no reason to ask.
  const fresh = noticed.filter((n) => n.updatedAt.getTime() > now.getTime() - 86_400_000)
  const known = ahead.events.length + deadlines.length + fresh.length + open.filter((t) => t.status === 'waiting_on_user').length > 0
  return { text, known, events: new Set(ahead.events.flatMap((e) => (e.id ? [e.id] : []))), deadlines: new Set(deadlines.map((d) => d.id)) }
}

/** What the model is asked overnight. */
export const BRIEF_RULE = `You decide whether a personal assistant should write to one person this morning, and what about, from what it already knows of their day. Most mornings it should not: a message they did not need teaches them to ignore the next one. Write only when something today or tomorrow genuinely needs them and the assistant can move it forward now: a meeting or call worth preparing for, a deadline, a reply someone waits for, a renewal about to lapse, something under way that needs their answer. A light or empty day is not a reason to write, and neither is a routine event (a standup, a gym class, a lunch, a recurring one-to-one), a nice-to-have idea, or general advice. If you are unsure whether they would be glad of it, leave it out. Pick at most ${BRIEF_MAX_ITEMS}, and fewer is better. Most pressing first. Nothing already handled, nothing they already have a doc or a suggested task for, no newsletters or promotions, and nothing medical, legal, intimate or about money trouble. Each must rest on something given here (an event, a deadline, a mail, their own words), never on a guess.

For each, choose how the assistant helps:
- doc: a short prep doc it writes now, from only what is given here (what is known, then what to ask or bring). Every line carries where it came from: label as they would name it, kind one of ${SOURCE_KINDS.join(', ')}, at the day. A line of your own is kind inferred. Give event_id when it is for an event listed.
- task: a task to suggest, which runs only when they start it: why it matters, 2 to 4 steps, what the assistant will do once started, and the facts it rests on with their sources.
- read: work the assistant begins itself at 8 in the morning, when what it needs is in a file or a whole mail that an event listed here names (give its event_id) and it can only read and draft (never send, pay or book). Say exactly what to read and what doc to make.
Give schedule_id when it is a deadline listed. Tool of the day: at most one service they have not connected, and only when something given here shows it would have helped this week (build notices from a service in their mail, meeting invites from a notes app); why says that, from what was seen. Leave it out otherwise. The headline is one plain sentence on what matters today ("Your chat with Prateek is at 6, and the domain check is due tomorrow."). Titles are plain enough for a locked screen. Write complete, plain sentences with no colons, semicolons or dashes. If nothing needs them, give no items: no message is sent.`

const FACT = { type: 'object', properties: { text: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string', enum: [...SOURCE_KINDS] }, at: { type: 'string' } }, required: ['text', 'label', 'kind'], additionalProperties: false }
export const BRIEF_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    tool: { type: 'object', properties: { provider: { type: 'string' }, why: { type: 'string' } }, required: ['provider', 'why'], additionalProperties: false },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['doc', 'task', 'read'] },
          title: { type: 'string' },
          why: { type: 'string', description: 'The fact and its date, and why it matters, in one or two sentences.' },
          suggestion: { type: 'string', description: 'What you suggest and why, in one sentence.' },
          once_started: { type: 'string', description: 'For a task: what the assistant will do once started.' },
          steps: { type: 'array', items: { type: 'string' } },
          facts: { type: 'array', items: FACT },
          sections: { type: 'array', items: { type: 'object', properties: { heading: { type: 'string' }, numbered: { type: 'boolean' }, items: { type: 'array', items: FACT } }, required: ['heading', 'items'], additionalProperties: false } },
          read: { type: 'string', description: 'For read: exactly what to read and the doc to make from it.' },
          event_id: { type: 'string' },
          schedule_id: { type: 'string' },
        },
        required: ['kind', 'title', 'why', 'suggestion'],
        additionalProperties: false,
      },
    },
  },
  required: ['headline', 'items'],
  additionalProperties: false,
}

type Fact = { text: string; label: string; kind: (typeof SOURCE_KINDS)[number]; at?: string }
export interface BriefAnswer {
  headline: string
  tool?: { provider: string; why: string }
  items: Array<{ kind: 'doc' | 'task' | 'read'; title: string; why: string; suggestion: string; once_started?: string; steps?: string[]; facts?: Fact[]; sections?: Array<{ heading: string; numbered?: boolean; items: Fact[] }>; read?: string; event_id?: string; schedule_id?: string }>
}

/** One item of a brief as it is kept and said: what was made, and its link. */
export interface BriefItem { kind: 'doc' | 'task' | 'read'; id: string; title: string; link: string; why: string; suggestion: string; onceStarted?: string; scheduleId?: string }

/**
 * The brief_prepare job: asks for the brief at the batch price, unless their pace turns it off, nothing is known, or
 * nothing changed since yesterday's. One row a person a day: a second run for the same day does nothing.
 */
export async function prepareBrief(userId: string, now = new Date()): Promise<'asked' | 'off' | 'empty' | 'unchanged' | 'ignored' | 'had'> {
  const u = await users.byId(userId)
  if (!u || u.status !== 'active') return 'off'
  if (!mayRaise('brief', prefsOf(u))) return (briefsTotal.inc({ what: 'off' }), 'off')
  // Someone who set up a brief of their own (schedule kind brief, in their own words) has theirs, and not two.
  if ((await schedules.active(u.id, 30)).some((s) => s.kind === 'brief')) return (briefsTotal.inc({ what: 'off' }), 'off')
  const day = localDay(now, u.timeZone)
  const sendAt = nextRun(BRIEF_AT, u.timeZone, now) ?? new Date(now.getTime() + 5 * 3600_000)
  const inputs = await inputsOf(u, now)
  // The first line names the day; the rest is what it was prepared from.
  const hash = createHash('sha256').update(inputs.text.split('\n').slice(1).join('\n')).digest('hex')
  const [last] = await q<{ inputs_hash: string }>(`SELECT inputs_hash FROM briefs WHERE user_id = $1 AND day < $2 ORDER BY day DESC LIMIT 1`, [userId, day])
  const skip = !inputs.known ? 'empty' : last?.inputs_hash === hash ? 'unchanged' : (await ignored(u)) ? 'ignored' : undefined
  const [row] = await q<{ id: string }>(`INSERT INTO briefs (id, user_id, day, state, inputs_hash, send_at) VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5) ON CONFLICT (user_id, day) DO NOTHING RETURNING id`, [userId, day, skip ? 'skipped' : 'asked', hash, sendAt])
  if (!row) return 'had'
  if (skip) return (briefsTotal.inc({ what: skip }), skip)
  await decideLater({ userId, purpose: 'morning_brief', model: config.models.main, system: BRIEF_RULE, input: inputs.text, schema: BRIEF_SCHEMA, then: 'brief_prepared', payload: { briefId: row.id, events: [...inputs.events], deadlines: [...inputs.deadlines] } })
  briefsTotal.inc({ what: 'asked' })
  return 'asked'
}

/**
 * True when the last two briefs went unanswered: both were sent after they last used Impulse at all, and no doc Impulse
 * made them was opened since (opening one is reading the brief, with or without a reply). Someone who does not read
 * them gets none until they come back (users.touch), and what is urgent still reaches them through the deadline
 * reminders and check-ins. Two rows of briefs_user_day, and their unasked docs on pages_unasked_created.
 */
async function ignored(u: User): Promise<boolean> {
  const sent = await q<{ sent_at: Date }>(`SELECT sent_at FROM briefs WHERE user_id = $1 AND state = 'sent' ORDER BY day DESC LIMIT 2`, [u.id])
  const used = u.lastUsedAt?.getTime() ?? 0
  if (sent.length < 2 || !sent.every((b) => b.sent_at.getTime() > used)) return false
  const since = sent[1]!.sent_at
  const [read] = await q(`SELECT 1 FROM pages WHERE user_id = $1 AND made_unasked AND created_at > $2::timestamp - interval '14 days' AND opened_at > $2 LIMIT 1`, [u.id, since])
  return !read
}

const plain = (s: string | undefined) => (s ?? '').trim()
/**
 * What may not be kept from a brief, as suggest_task and make_doc refuse it: a number that identifies or pays anywhere,
 * and, since Impulse starts the brief itself, any health detail but what the person said themselves.
 */
function refused(words: string[], facts: Fact[]): boolean {
  if (words.some((w) => identifying(w)) || facts.some((f) => identifying(f.text) || identifying(f.label))) return true
  return words.some((w) => healthDetail(w)) || facts.some((f) => f.kind !== 'said' && (healthDetail(f.text) || healthDetail(f.label)))
}

/** What a suggested task does once started: the suggestion, and everything it rests on, so it does not start blind. */
function instructionsOf(it: BriefAnswer['items'][number]): string {
  const facts = (it.facts ?? []).map((f) => `- ${f.text} (${f.label}${f.at ? `, ${f.at}` : ''})`)
  const steps = (it.steps ?? []).map((s, n) => `${n + 1}. ${s}`)
  return [
    `${plain(it.title)}. ${plain(it.why)}`,
    `What was suggested: ${plain(it.suggestion)}${it.once_started ? ` Once started: ${plain(it.once_started)}` : ''}`,
    ...(facts.length ? [`What it rests on, with where each came from:\n${facts.join('\n')}`] : []),
    ...(steps.length ? [`The steps suggested:\n${steps.join('\n')}`] : []),
  ].join('\n\n')
}

/**
 * The brief_prepared job: the answer, made into what the person can open. Taken once (asked to making), so a job run
 * twice makes nothing twice. Each item is checked as the tools check it: no number that identifies or pays, a title fit
 * for a locked screen, an event or deadline only of theirs, a doc never made twice for one event.
 */
export async function makeBrief(p: { briefId: string; events?: string[]; deadlines?: string[]; result: BriefAnswer }): Promise<BriefItem[] | undefined> {
  const [b] = await q<{ user_id: string; send_at: Date }>(`UPDATE briefs SET state = 'making' WHERE id = $1 AND state = 'asked' RETURNING user_id, send_at`, [p.briefId])
  if (!b) return undefined
  const u = (await users.byId(b.user_id))!
  const theirEvents = new Set(p.events ?? [])
  const theirDeadlines = new Set(p.deadlines ?? [])
  const made: BriefItem[] = []
  // Whatever happens part way, the brief never stays half taken: with nothing made yet it is put back for the job's
  // retry, and with something made it is kept and sent with what was made, so no doc or task is left behind unsaid.
  try {
    for (const it of (p.result.items ?? []).slice(0, BRIEF_MAX_ITEMS)) {
      const title = plain(it.title).slice(0, 120)
      const facts = it.facts ?? []
      const sectionFacts = (it.sections ?? []).flatMap((x) => [{ text: x.heading, label: '', kind: 'inferred' as const }, ...x.items])
      if (!title || notForLockScreen(title) || refused([title, it.why, it.suggestion, it.once_started ?? '', it.read ?? '', ...(it.steps ?? [])], [...facts, ...sectionFacts])) continue
      const event = it.event_id && theirEvents.has(it.event_id) ? it.event_id : undefined
      const scheduleId = it.schedule_id && theirDeadlines.has(it.schedule_id) ? it.schedule_id : undefined
      // An item rests on something known (an event or deadline of theirs, or a line from their mail, calendar, files or
      // own words), never on a guess alone: a filler item would make a message out of nothing. Reading begins only for
      // what an event of theirs names.
      const sourced = [...facts, ...(it.sections ?? []).flatMap((x) => x.items)].some((f) => f.kind !== 'inferred' && f.kind !== 'web')
      if (!(event || scheduleId || sourced) || (it.kind === 'read' && !event)) continue
      const base = { title, why: plain(it.why), suggestion: plain(it.suggestion), ...(scheduleId ? { scheduleId } : {}) }
      if (it.kind === 'doc' || it.kind === 'read') {
        // Docs they leave unread are made no more until they open one; the item may still come as a suggested task.
        if (await pages.unread(u.id)) continue
      }
      if (it.kind === 'doc') {
        if (event && (await pages.docFor(u.id, event))) continue
        const sections = (it.sections ?? []).map((s) => ({ heading: s.heading, ...(s.numbered ? { numbered: true } : {}), items: s.items.map((f) => ({ text: f.text, source: { label: f.label, kind: f.kind, ...(f.at ? { at: f.at } : {}) } })) }))
        const r = await pages.saveDoc(u.id, { title, doc: { lede: base.why, sections }, summary: base.suggestion, unasked: true, ...(event ? { sourceRef: event } : {}), ...(u.name ? { madeFor: u.name.trim().split(/\s+/)[0]! } : {}) })
        if ('refused' in r) continue
        made.push({ kind: 'doc', id: r.id, link: r.url, ...base })
      } else if (it.kind === 'task') {
        const t = await tasks.suggest(u.id, {
          title, why: base.why, instructions: instructionsOf(it), steps: (it.steps ?? []).slice(0, 5).map((text) => ({ text })), offer: plain(it.once_started) || base.suggestion,
          fromAccount: facts.some((f) => f.kind === 'mail' || f.kind === 'calendar' || f.kind === 'drive'), careful: false,
          updates: facts.map((f) => ({ text: f.text, sourceLabel: f.at ? `${f.label}, ${f.at}` : f.label, sourceKind: f.kind })),
        })
        if (!t) continue
        made.push({ kind: 'task', id: t.id, link: taskLink(t.id), ...(it.once_started ? { onceStarted: plain(it.once_started) } : {}), ...base })
      } else if (it.kind === 'read' && plain(it.read)) {
        // Begun on its own, reading and drafting only, at the brief's own hour: its news never comes in the night.
        if (!(await allow(`ownwork:${u.id}`, OWN_WORK_A_DAY, windows.DAY))) continue
        const t = await tasks.create(u.id, title, null, null, `${plain(it.read)} Make the doc with make_doc${event ? `, event_id ${event}` : ''}, then finish with its link.\n\n${ON_ITS_OWN}\n${ON_ITS_OWN_RULES}`, false)
        await jobs.add('task_run', u.id, { taskId: t.id }, b.send_at)
        made.push({ kind: 'read', id: t.id, link: taskLink(t.id), ...base })
      }
    }
  } catch (err) {
    if (!made.length) {
      await q(`UPDATE briefs SET state = 'asked' WHERE id = $1 AND state = 'making'`, [p.briefId])
      throw err
    }
    console.error(`[brief] ${p.briefId} made ${made.length} of its items, then failed; sending what was made:`, String(err).slice(0, 300))
    briefsTotal.inc({ what: 'failed' })
  }
  const tool = await toolOfTheDay(u.id, p.result.tool)
  // The headline is said as it is: one that names what a locked screen must not show, or holds what may not be kept,
  // is left out (the wake opens with the items).
  const headline = plain(p.result.headline)
  const sayable = headline && !notForLockScreen(headline) && !refused([headline], []) ? headline : ''
  await q(`UPDATE briefs SET state = $2, items = $3 WHERE id = $1`, [p.briefId, made.length ? 'ready' : 'skipped', JSON.stringify({ headline: sayable, items: made, ...(tool ? { tool } : {}) })])
  briefsTotal.inc({ what: made.length ? 'made' : 'empty' })
  return made
}

/** How often a brief may name a tool of the day, and how long before the same one is named again. */
export const TOOL_EVERY_DAYS = 7
export const TOOL_AGAIN_DAYS = 30

/**
 * The tool of the day a brief may end with, held in code: a service they could connect and have not, no other named
 * in the last week, and not this one in the last month. Read from their own briefs (briefs_user_day).
 */
async function toolOfTheDay(userId: string, asked: BriefAnswer['tool']): Promise<{ provider: string; name: string; why: string } | undefined> {
  if (!asked?.provider || !plain(asked.why) || identifying(asked.why) || notForLockScreen(asked.why)) return undefined
  const service = (await unconnected(userId)).find((c) => c.id === asked.provider)
  if (!service) return undefined
  const [recent] = await q<{ week: number; same: number }>(`SELECT count(*) FILTER (WHERE created_at > now() - $2 * interval '1 day')::int AS week, count(*) FILTER (WHERE items->'tool'->>'provider' = $3)::int AS same
    FROM briefs WHERE user_id = $1 AND items ? 'tool' AND created_at > now() - $4 * interval '1 day'`, [userId, TOOL_EVERY_DAYS, service.id, TOOL_AGAIN_DAYS])
  if (recent && (recent.week > 0 || recent.same > 0)) return undefined
  return { provider: service.id, name: service.name, why: plain(asked.why) }
}

/**
 * The morning pass: briefs whose 08:00 has come, at most `limit`, each taken once in the statement that marks it sent
 * (or let go, past BRIEF_LATE_HOURS), and in the same transaction the wake that says it and the morning's deadline
 * reminder the brief already names, so it is never said twice. Served by briefs_ready.
 */
export async function sendBriefs(now = new Date(), batch = BRIEF_BATCH): Promise<number> {
  return (await drain('briefs-morning', (limit) => sendBatch(now, limit), batch)).queued
}

async function sendBatch(now: Date, limit: number): Promise<{ taken: number; queued: number }> {
  const sent = await tx(async (c) => {
    const { rows } = await c.query<{ id: string; user_id: string; items: { headline: string; items: BriefItem[]; tool?: { provider: string; name: string; why: string } }; late: boolean }>(
      `WITH due AS (SELECT id FROM briefs WHERE state = 'ready' AND send_at <= $1 ORDER BY send_at LIMIT $2 FOR UPDATE SKIP LOCKED)
       UPDATE briefs b SET state = CASE WHEN b.send_at < $1::timestamp - $3 * interval '1 hour' THEN 'skipped' ELSE 'sent' END, sent_at = $1
       FROM due WHERE b.id = due.id RETURNING b.id, b.user_id, b.items, b.send_at < $1::timestamp - $3 * interval '1 hour' AS late`,
      [now, limit, BRIEF_LATE_HOURS],
    )
    const go = rows.filter((r) => !r.late)
    if (rows.length > go.length) briefsTotal.inc({ what: 'late' }, rows.length - go.length)
    for (const r of go) {
      const named = r.items.items.flatMap((i) => (i.scheduleId ? [i.scheduleId] : []))
      if (named.length) await c.query(`UPDATE schedules SET active = false WHERE user_id = $1 AND id = ANY($2) AND kind = 'anticipate' AND next_run_at < $3::timestamp + interval '6 hours'`, [r.user_id, named, now])
    }
    // Each wake with its brief, in this transaction: a brief marked sent always has the wake that says it.
    for (const r of go) {
      await c.query(`INSERT INTO events (id, user_id, kind, payload) VALUES (gen_random_uuid()::text, $1, 'initiative', $2)`, [r.user_id, JSON.stringify({ kind: 'brief', briefId: r.id, headline: r.items.headline, items: r.items.items, ...(r.items.tool ? { tool: r.items.tool } : {}) })])
      await events.wake(r.user_id, undefined, TIMELY, c)
    }
    return { taken: rows.length, queued: go.length }
  })
  if (sent.queued) briefsTotal.inc({ what: 'sent' }, sent.queued)
  return sent
}

/**
 * A brief asked overnight whose answer never came is told to the people who run Impulse (alertOwner says it once a
 * day). Hourly, and on briefs_unfinished, which holds only briefs still asked or being made: with none stuck it reads
 * nothing.
 */
export async function watchStuckBriefs(now = new Date()): Promise<number> {
  const [stuck] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM briefs WHERE state IN ('asked', 'making') AND created_at < $1::timestamp - interval '12 hours' AND created_at > $1::timestamp - interval '2 days'`, [now])
  if (stuck && stuck.n > 0) await alertOwner('briefs-stuck', `${stuck.n} morning briefs were asked for over 12 hours ago and never made. Check the batch calls (purpose morning_brief) and the brief_prepared jobs.`)
  return stuck?.n ?? 0
}

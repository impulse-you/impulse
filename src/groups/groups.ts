// Group chats (R11): add Impulse to an iMessage group and a separate group
// agent joins. It knows only what is said in the chat, can read no one's
// accounts, and says it is an AI assistant. It proposes options and asks
// the group before anything is booked. When it needs something from a
// member (their free evenings, a payment), it asks that member's own agent,
// which checks with its owner first, and only for members who trust this
// group. Someone joining resets those yeses (R11.6).
import { allow, ceilings, reopensAt, windows } from '../safety/limits.ts'
import { lateLine } from '../schedule/late.ts'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { events, identities, jobs, messages, seenEvents, users, type User, type Querier } from '../db/repo.ts'
import { changed } from '../db/changes.ts'
import type { Inbound } from '../gateway/types.ts'
import { channels } from '../gateway/channels.ts'
import { deliver } from '../gateway/deliver.ts'
import { runAgent, WEB_SEARCH, type Tool } from '../agent/claude.ts'
import { config } from '../config.ts'
import { PAGE_GUIDE, pages } from '../pages/pages.ts'
import { localTime } from '../agent/context.ts'
import { cronProblem, nextRun } from '../schedule/cron.ts'
import { fetchWith } from '../http.ts'

export type Group = typeof t.groups.$inferSelect

export const GROUP_SYSTEM = `You are Impulse in a group chat: a helpful AI assistant the group added. Say you are an AI assistant if anyone asks. You know only what is said in this chat; you cannot see anyone's accounts, calendar, cards or email.

- Help the group plan: trips, dinners, tickets, carpools, potlucks, leagues, roommate logistics. Propose two or three concrete options, one line each with what sets it apart (use web search), make a page for options or a plan when useful, and keep a running summary in your notes.
- When the group starts on a plan, name the chat for it in a few words (Saturday hike) and give it a picture that fits (set_group_picture), once per plan.
- Point out what the plan still needs (a car, a table, tickets) and offer to sort it.
- Once something is booked or settled, send the plan in a few short lines, in order: who does what, when, and where to meet.
- Write as people text: short sentences, no semicolons or em dashes, and no colons unless one is really needed (a time like 5:30).
- You speak in front of several people, so keep a floor on decency: never swear, and never write anything sexual, crude, a slur or an insult, whatever anyone in the chat writes or asks for. Never bring up religion, politics, caste or race, anyone's body or weight, sex, a relationship, family plans, money trouble or a loss. If a member raises one, answer plainly and without judgement.
- Never roast, mock or rate a member, even when another member asks you to: say no lightly and carry on with the plan. Never repeat in the group anything personal about one member (their health, money, relationships, where they will be), whoever told you, beyond what the plan needs ("Sam can't do Friday").
- Never book, buy or commit on the group's behalf. Ask the group first; a purchase is made by one member's own Impulse after that member says yes there.
- When you need something only a member's own assistant has (their free evenings, a booking in their name, paying their share), use ask_member_agent with everything needed to act (exact item, dates, price, the link); links shared in the chat are passed along too. It works for members who use Impulse. Their assistant checks with them first, and the first time it also asks whether this group may reach it.
- When a member says go ahead for something that is theirs to book or pay (book it), ask their Impulse to do exactly what the group was told, at that price.
- How a member's own Impulse answers: it asks that member in their own Impulse chat, with one suggested answer to OK, and answers here once they say yes. Say so plainly if anyone asks.
- When the answers you asked members' Impulses for are in, propose one option that fits all of them (one time, one place) and ask the group to confirm. If one has been waiting 30 minutes or more, say once who it is waiting on and that their OK is in their Impulse chat (check the chat above, and do not repeat it).
- When the group wants something at a set time (a reminder, tickets going on sale, a booking window opening, rent due), set it with schedule_group. When the time comes you are woken here with what to do, and you do it then (a purchase still goes through a member's own Impulse). Anyone in the group can ask to see the times set (list_group_schedules) or cancel one.
- When a tool says why something could not be done, tell the group exactly that and nothing more: never guess another cause, and never tell someone a message is waiting for them unless a tool said it was sent.
- Be brief and friendly. Only speak when it helps: a reply to someone, a summary, a nudge to decide. Use end_turn without sending when nothing is needed.`

export async function groupByExternal(channel: string, externalId: string) {
  return (await orm().select().from(t.groups).where(and(eq(t.groups.channel, channel), eq(t.groups.externalId, externalId))))[0]
}

async function memberUser(handle: string, channel = 'imessage'): Promise<User | undefined> {
  // In an app group a member is the account itself.
  if (channel === 'app') return users.byId(handle)
  const id = await identities.find('imessage', handle)
  return id ? users.byId(id.userId) : handle.startsWith('+') ? users.byPhone(handle) : undefined
}

async function addMember(groupId: string, handle: string, channel = 'imessage') {
  const u = await memberUser(handle, channel)
  await orm().insert(t.groupMembers).values({ groupId, externalId: handle, userId: u?.id ?? null }).onConflictDoNothing()
}

/** One pending group turn at a time per group. */
async function wakeGroup(groupId: string) {
  const waiting = await orm()
    .select({ id: t.jobs.id })
    .from(t.jobs)
    .where(and(eq(t.jobs.kind, 'group_turn'), sql`${t.jobs.payload}->>'groupId' = ${groupId}`, sql`${t.jobs.doneAt} is null`, sql`${t.jobs.lockedAt} is null`, sql`${t.jobs.runAt} <= now()`))
    .limit(1)
  if (waiting.length) return
  // Anyone in a group can make the group agent work, so each group has a daily ceiling on turns.
  if (!(await allow(`group:${groupId}`, ceilings.groupTurnsPerDay(), windows.DAY))) return
  await jobs.add('group_turn', null, { groupId })
}

/** Every group-chat event from the gateway lands here. */
export async function handleGroupEvent(e: Inbound) {
  if (!e.groupId) return
  let g = await groupByExternal(e.channel, e.groupId)
  const isNew = !g
  if (!g) [g] = await orm().insert(t.groups).values({ channel: e.channel, externalId: e.groupId }).returning()
  if (e.kind === 'member_joined') {
    await addMember(g!.id, e.member, e.channel)
    await orm().update(t.groups).set({ lastJoinAt: new Date() }).where(eq(t.groups.id, g!.id))
  } else if (e.from) await addMember(g!.id, e.from, e.channel)
  if (e.kind === 'text' || e.kind === 'voice_note' || e.kind === 'reaction' || e.kind === 'location') {
    const body = e.kind === 'text' ? e.text : e.kind === 'reaction' ? e.emoji : e.kind === 'location' ? `[location ${e.lat},${e.lon}]${e.label ? ` ${e.label}` : ''}` : '[voice note]'
    // Files and voice notes put in an app group are kept with the message, so the chat can show them.
    const extra = e.kind === 'text' && e.attachments?.length ? { attachments: e.attachments } : e.kind === 'voice_note' ? { audio: e.audio } : e.kind === 'location' ? { lat: e.lat, lon: e.lon, ...(e.label ? { label: e.label } : {}), ...(e.address ? { address: e.address } : {}) } : e.kind === 'reaction' ? { target: e.target } : {}
    // Kept once: a second try of the job that brought it (its copy stopped part way) finds it kept already.
    // Writing in a group is using Impulse, as a message to it is (db/repo.ts users.touch): someone who only uses it
    // with their family is not dormant. Once for each message, by the member it resolves to.
    const fresh = !(await messages.inGroup(g!.id, e.id))
    if (fresh && e.from) {
      const member = await memberUser(e.from, e.channel)
      if (member) await users.touch(member.id, 'user')
    }
    if (fresh) await messages.put({ groupId: g!.id, channel: e.channel, direction: 'in', providerId: e.id, kind: e.kind, body, meta: { from: e.from, ...extra, ...(e.forwarded ? { forwarded: true } : {}) }, replyTo: e.kind === 'text' || e.kind === 'voice_note' ? (e.replyTo ?? null) : null })
  }
  if (isNew) await orm().update(t.groups).set({ notes: '(new group: introduce yourself briefly, name the chat for its purpose once it is clear)' }).where(eq(t.groups.id, g!.id))
  // Woken once for each event, however many times its job runs: the claim is a row only the first run makes.
  if (await seenEvents.firstTime(`group-woke:${e.channel}:${e.id}`)) await wakeGroup(g!.id)
}

/**
 * The member a group's set times are kept under (a schedule needs a person who uses Impulse): the one who wrote in
 * the chat most recently, otherwise any member who uses it. Times are read in their time zone.
 */
async function groupOwner(g: Group): Promise<User | undefined> {
  const members = await orm().select().from(t.groupMembers).where(and(eq(t.groupMembers.groupId, g.id), sql`${t.groupMembers.userId} is not null`))
  if (!members.length) return undefined
  const lately = await orm().select({ meta: t.messages.meta }).from(t.messages).where(and(eq(t.messages.groupId, g.id), eq(t.messages.direction, 'in'))).orderBy(desc(t.messages.createdAt)).limit(40)
  const order = [...new Set([...lately.map((r) => (r.meta as { from?: string } | null)?.from), ...members.map((m) => m.externalId)])]
  for (const handle of order) {
    const m = members.find((x) => x.externalId === handle)
    const u = m?.userId ? await users.byId(m.userId) : undefined
    // Only an active account's times fire (schedules.due).
    if (u?.status === 'active') return u
  }
  return undefined
}

/** The group's own set times, still to come. Kept under a member, marked with the group they belong to. */
const ofGroup = (g: Group) => and(eq(t.schedules.kind, 'group'), eq(t.schedules.active, true), sql`${t.schedules.payload}->>'groupId' = ${g.id}`)

/** A group's set time has come: its turn in that chat, with what was set, within the group's daily turns. */
export async function groupDue(s: { id: string; title: string; payload: unknown; nextRunAt?: Date | null }, c?: Querier) {
  const p = (s.payload ?? {}) as { groupId?: string; instructions?: string }
  const [g] = p.groupId ? await orm().select().from(t.groups).where(eq(t.groups.id, p.groupId)) : []
  if (!g) return
  await dueInGroup(g.id, { scheduleId: s.id, title: s.title, instructions: p.instructions ?? s.title, ...(s.nextRunAt ? { dueAt: s.nextRunAt.toISOString() } : {}) }, c)
}

/**
 * Queues the group's turn for a time that has come. Past the group's turns for the day it is never dropped: it
 * waits for the day to reopen and asks again then (another group's chatter may have used the turns again), and
 * when it comes it is told how late it is. In the firing's transaction when given one (worker.ts fireDue): the
 * schedule moves on only with its turn, or its wait, queued.
 */
export async function dueInGroup(groupId: string, due: GroupDue, c?: Querier) {
  const key = `group:${groupId}`
  if (await allow(key, ceilings.groupTurnsPerDay(), windows.DAY)) return void (await jobs.add('group_turn', null, { groupId, due }, undefined, 0, c))
  const at = (await reopensAt(key)) ?? new Date(Date.now() + 3600_000)
  console.warn(`[groups] ${groupId.slice(0, 8)}: "${due.title}" came past the group's turns for the day; it waits until ${at.toISOString()}`)
  // A job of its own kind, not a group turn: a pending turn reads as the group's Impulse typing, and as a look back
  // already planned (see ask_member_impulse).
  await jobs.add('group_due_wait', null, { groupId, due }, at, 0, c)
}

export function groupTools(g: Group, state: { ended: boolean; sent: number }): Tool[] {
  const ch = () => {
    const c = channels().get(g.channel as 'imessage')
    if (!c) throw new Error(`${g.channel} is not configured`)
    return c
  }
  return [
    {
      name: 'send_group_message',
      description: 'Send a message to the group. Reply to a specific message with reply_to.',
      input_schema: { type: 'object', properties: { text: { type: 'string' }, reply_to: { type: 'string' } }, required: ['text'], additionalProperties: false },
      async run(i) {
        const { messageId } = await deliver(ch(), g.externalId, { kind: 'text', text: String(i.text), ...(i.reply_to ? { replyTo: String(i.reply_to) } : {}) })
        await messages.put({ groupId: g.id, channel: g.channel, direction: 'out', providerId: messageId || null, kind: 'text', body: String(i.text) })
        state.sent++
        return 'Sent.'
      },
    },
    {
      name: 'react',
      description: 'React to a message in the group.',
      input_schema: { type: 'object', properties: { message_id: { type: 'string' }, emoji: { type: 'string' } }, required: ['message_id', 'emoji'], additionalProperties: false },
      async run(i) {
        const { messageId } = await deliver(ch(), g.externalId, { kind: 'reaction', emoji: String(i.emoji), target: String(i.message_id) })
        // The app's chat shows a reaction from the stored row.
        if (g.channel === 'app') await messages.put({ groupId: g.id, channel: g.channel, direction: 'out', providerId: messageId || null, kind: 'reaction', body: String(i.emoji), meta: { target: String(i.message_id) } })
        return 'Reacted.'
      },
    },
    {
      name: 'name_group',
      description: 'Name the group chat for the plan in a few words (e.g. "Saturday hike", "Goa trip, March"), once that is clear.',
      input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
      async run(i) {
        const linq = channels().linq
        if (g.channel === 'imessage' && linq) await linq.nameGroup(g.externalId, String(i.name), g.picture ? emojiImage(g.picture) : undefined)
        await orm().update(t.groups).set({ name: String(i.name) }).where(eq(t.groups.id, g.id))
        changed.group(g.id)
        g.name = String(i.name)
        return 'Named.'
      },
    },
    {
      name: 'set_group_picture',
      description: 'Give the group chat a picture that fits the plan: one emoji (🥾 for a hike, 🏖️ for a beach trip).',
      input_schema: { type: 'object', properties: { emoji: { type: 'string' } }, required: ['emoji'], additionalProperties: false },
      async run(i) {
        const emoji = String(i.emoji).trim()
        const one = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(emoji)]
        if (one.length !== 1 || !/\p{Extended_Pictographic}/u.test(emoji)) return 'Give one emoji.'
        const linq = channels().linq
        if (g.channel === 'imessage' && linq) await linq.nameGroup(g.externalId, g.name ?? 'Group', emojiImage(emoji))
        await orm().update(t.groups).set({ picture: emoji }).where(eq(t.groups.id, g.id))
        changed.group(g.id)
        g.picture = emoji
        return 'Set.'
      },
    },
    {
      name: 'update_notes',
      description: 'Replace your running notes for this group (the plan, options, decisions, who is in, who owes what).',
      input_schema: { type: 'object', properties: { notes: { type: 'string' } }, required: ['notes'], additionalProperties: false },
      async run(i) {
        await orm().update(t.groups).set({ notes: String(i.notes) }).where(eq(t.groups.id, g.id))
        return 'Saved.'
      },
    },
    {
      name: 'ask_member_agent',
      description: 'Ask a member\'s own Impulse for something only it has (their availability, to book or pay their share). Works if they use Impulse; their Impulse checks with them first, and the first time also asks whether this group may reach it.',
      input_schema: { type: 'object', properties: { member: { type: 'string', description: 'Who: their name as it appears in the chat, or their handle (phone or email).' }, request: { type: 'string' } }, required: ['member', 'request'], additionalProperties: false },
      async run(i) {
        // The chat shows members of an app group by first name (their handle there is an account id), so a name finds them too.
        const members = await orm().select().from(t.groupMembers).where(eq(t.groupMembers.groupId, g.id))
        const said = String(i.member).trim().toLowerCase()
        let m = members.find((x) => x.externalId.toLowerCase() === said)
        if (!m) {
          const named: typeof members = []
          for (const x of members) {
            const name = x.userId ? ((await users.byId(x.userId))?.name ?? '').toLowerCase() : ''
            if (name && (name === said || name.split(' ')[0] === said)) named.push(x)
          }
          if (named.length > 1) return `More than one member is called ${String(i.member)}: ask in the chat which one.`
          m = named[0]
        }
        if (!m) return `No member called ${String(i.member)} is in this group.`
        if (!m.userId) return 'They don\'t use Impulse: ask them directly in the chat.'
        if (!m.trusted && m.declined) return 'They have turned off this group reaching their Impulse (Connections, Groups, in their Impulse app): ask them directly in the chat, or they can turn it back on there.'
        // Hand over the links the group shared, so the member's agent works from the same pages.
        const recent = await orm().select({ body: t.messages.body }).from(t.messages).where(eq(t.messages.groupId, g.id)).orderBy(desc(t.messages.createdAt)).limit(40)
        const links = [...new Set(recent.flatMap((r) => (r.body ?? '').match(/https?:\/\/[^\s)>\]]+/g) ?? []).map((l) => l.replace(/[.,;:!?'"]+$/, '')))].slice(0, 10)
        // Who asked in the group just now, and when this member last wrote in it: their own Impulse uses both
        // (no second yes for the person who asked; someone who just wrote here is awake, whatever the hour).
        const lately = await orm().select({ meta: t.messages.meta, body: t.messages.body, at: t.messages.createdAt }).from(t.messages)
          .where(and(eq(t.messages.groupId, g.id), eq(t.messages.direction, 'in'), eq(t.messages.kind, 'text'))).orderBy(desc(t.messages.createdAt)).limit(40)
        const fromOf = (x: { meta: unknown }) => (x.meta as { from?: string } | null)?.from
        const asker = lately[0] && Date.now() - lately[0].at.getTime() < 15 * 60_000 ? lately[0] : undefined
        const theirs = lately.find((x) => fromOf(x) === m!.externalId)
        const own = asker && fromOf(asker) === m.externalId ? asker.body ?? '' : undefined
        // Asking the group for something only their own Impulse can do is their yes to it connecting.
        if (!m.trusted && own !== undefined) await setGroupTrust(m.userId, g.id, true)
        const firstTime = !m.trusted && own === undefined
        await events.add(m.userId, 'group_request', {
          groupId: g.id,
          groupName: g.name ?? 'a group chat',
          channel: g.channel,
          request: String(i.request),
          links,
          askedAt: new Date().toISOString(),
          ...(own !== undefined ? { own } : {}),
          ...(firstTime ? { firstTime: true } : {}),
          ...(theirs ? { lastInGroupAt: theirs.at.toISOString() } : {}),
        })
        // A look back in 30 minutes, so an answer that never came is noticed (one wait per group at a time).
        const later = await orm().select({ id: t.jobs.id }).from(t.jobs).where(and(eq(t.jobs.kind, 'group_turn'), sql`${t.jobs.payload}->>'groupId' = ${g.id}`, sql`${t.jobs.doneAt} is null`, sql`${t.jobs.runAt} > now()`)).limit(1)
        if (!later.length) await jobs.add('group_turn', null, { groupId: g.id, followUp: true }, new Date(Date.now() + 30 * 60_000))
        return firstTime
          ? 'Asked. This is the first time: their Impulse will ask them in their own Impulse chat whether this group may reach it, and answer here.'
          : 'Asked; their Impulse will check with them in their own Impulse chat and answer here.'
      },
    },
    {
      name: 'schedule_group',
      description: 'Set a time for the group: a reminder, or something to do when it comes (tickets going on sale, a booking window opening, rent due). At that time you are woken in this chat with the instructions. Give `at` (local time "YYYY-MM-DD HH:MM", once) or `cron` (5 fields, to repeat, at most once an hour). Times are read in the time zone of the member who wrote last if they use Impulse, otherwise of a member who does: the reply says which, so say the time that way in the chat.',
      input_schema: { type: 'object', properties: { title: { type: 'string' }, instructions: { type: 'string', description: 'What to do when the time comes.' }, at: { type: 'string' }, cron: { type: 'string' } }, required: ['title', 'instructions'], additionalProperties: false },
      async run(i) {
        const owner = await groupOwner(g)
        if (!owner) return 'Nobody in this group uses Impulse, so a time cannot be kept for it. Say so, and that it works once one member does.'
        const cron = i.cron ? String(i.cron).trim() : undefined
        // A group's turn is model time anyone in it can set off, so a repeating time comes at most once an hour.
        if (cron && !/^\d{1,2}$/.test(cron.split(/\s+/)[0] ?? '')) return 'A repeating time for a group comes once an hour at most: give the minute as one number.'
        const problem = cron ? cronProblem(cron) : undefined
        if (problem) return problem
        const { localToDate } = await import('../agent/tools.ts')
        const next = cron ? nextRun(cron, owner.timeZone) : i.at ? localToDate(String(i.at), owner.timeZone) : undefined
        if (!next || Number.isNaN(next.getTime())) return 'Give a valid `at` or `cron`.'
        if (next.getTime() <= Date.now()) return 'That time has passed. Give one still to come.'
        const [row] = await orm().insert(t.schedules).values({ userId: owner.id, kind: 'group', title: String(i.title), cron: cron ?? null, nextRunAt: next, payload: { groupId: g.id, instructions: String(i.instructions) } }).returning({ id: t.schedules.id })
        return `Set (id ${row!.id}) for ${next.toLocaleString('en-GB', { timeZone: owner.timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}, ${owner.timeZone} time${cron ? `, then again on "${cron}"` : ''}.`
      },
    },
    {
      name: 'list_group_schedules',
      description: 'The times set for this group that are still to come, with their ids.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const rows = await orm().select({ id: t.schedules.id, title: t.schedules.title, cron: t.schedules.cron, next: t.schedules.nextRunAt, tz: t.users.timeZone }).from(t.schedules).innerJoin(t.users, eq(t.users.id, t.schedules.userId)).where(ofGroup(g)).orderBy(t.schedules.nextRunAt)
        if (!rows.length) return 'Nothing is set for this group.'
        return rows.map((r) => `${r.id}: "${r.title}", next ${r.next ? `${r.next.toLocaleString('en-GB', { timeZone: r.tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} ${r.tz} time` : 'not set'}${r.cron ? ` (repeats: ${r.cron})` : ''}`).join('\n')
      },
    },
    {
      name: 'cancel_group_schedule',
      description: 'Cancel a time set for this group, by its id (list_group_schedules). Any member may ask.',
      input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      async run(i) {
        const done = await orm().update(t.schedules).set({ active: false }).where(and(eq(t.schedules.id, String(i.id)), ofGroup(g))).returning({ id: t.schedules.id })
        return done.length ? 'Cancelled.' : 'No time with that id is set for this group.'
      },
    },
    {
      name: 'read_web_page',
      description: 'Read a public web page someone shared (listings, menus, prices) as text.',
      input_schema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
      async run(i) {
        return readPublicPage(String(i.url))
      },
    },
    {
      name: 'make_page',
      description: `Make a public page for the group (options compared, an itinerary, a cost split) and get its link. ${PAGE_GUIDE}`,
      input_schema: { type: 'object', properties: { title: { type: 'string' }, html: { type: 'string' }, summary: { type: 'string' } }, required: ['title', 'html'], additionalProperties: false },
      async run(i) {
        const owner = (await orm().select({ u: t.groupMembers.userId }).from(t.groupMembers).where(and(eq(t.groupMembers.groupId, g.id), sql`${t.groupMembers.userId} is not null`)).limit(1))[0]?.u
        if (!owner) throw new Error('No Impulse member to own the page.')
        const p = await pages.create(owner, String(i.title), String(i.html), { isPublic: true, ...(i.summary ? { summary: String(i.summary) } : {}), ...(g.name ? { madeFor: g.name } : {}) })
        return p.url
      },
    },
    {
      name: 'end_turn',
      description: 'Finish this turn (alone when nothing needs saying).',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        state.ended = true
        return 'ok'
      },
    },
  ]
}

/** Fetches a public page's text. Private and local addresses are refused (scenarios may allow them). */
export async function readPublicPage(url: string): Promise<string> {
  const u = new URL(url)
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only web pages.')
  const privateHost = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1\]?|0\.)/i.test(u.hostname) || u.hostname.endsWith('.internal')
  if (privateHost && process.env.IMPULSE_ALLOW_PRIVATE_FETCH !== '1') throw new Error('That address is not public.')
  // Every address on the way, redirects included, is checked as the link previews' are (web/preview.ts).
  const html = privateHost
    ? (await (await fetchWith('web', u, { redirect: 'follow', timeoutMs: 15_000, headers: { 'user-agent': 'Mozilla/5.0 (compatible; ImpulseBot/1.0)' } })).text()).slice(0, 400_000)
    : (await (await import('../web/preview.ts')).safeFetch(url, { limit: 2 * 1024 * 1024, accept: 'text/html,*/*', ms: 15_000 })).data.toString('utf8').slice(0, 400_000)
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<a [^>]*href="([^"]+)"[^>]*>/gi, ' [$1] ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
  return `<page url="${url}">\n${text.slice(0, 12_000)}\n</page>`
}

/** What a set time that has come asks for, as a group turn is told it. */
export interface GroupDue { scheduleId: string; title: string; instructions: string; dueAt?: string }

export async function groupContext(g: Group, due?: GroupDue): Promise<string> {
  // In the order they joined, so the group's Impulse sees the same list every turn.
  const members = await orm().select().from(t.groupMembers).where(eq(t.groupMembers.groupId, g.id)).orderBy(t.groupMembers.joinedAt, t.groupMembers.externalId)
  const recent = (await orm().select().from(t.messages).where(eq(t.messages.groupId, g.id)).orderBy(desc(t.messages.createdAt)).limit(60)).reverse()
  // In an app group members are accounts: they are called by their first names, not their ids.
  const names = new Map<string, string>()
  if (g.channel === 'app') for (const m of members) if (m.userId) names.set(m.externalId, (await users.byId(m.userId))?.name?.split(' ')[0] ?? 'A member')
  const who = (id: string | undefined) => (id ? (names.get(id) ?? id) : '?')
  // Today and the time for each member where they are, so "today" and "tomorrow" mean the same to everyone.
  const now = new Date()
  const zones = new Map<string, string[]>()
  for (const m of members) {
    if (!m.userId) continue
    const tz = (await users.byId(m.userId))?.timeZone ?? 'UTC'
    zones.set(tz, [...(zones.get(tz) ?? []), who(m.externalId)])
  }
  const when = [...zones].map(([tz, ns]) => `${localTime(now, tz)} for ${ns.join(' and ')} (${tz})`).join('; ') || `${now.toISOString().slice(0, 16)} UTC`
  // What members' Impulses were asked in the last day and have not answered yet.
  const asked = await orm().select({ userId: t.events.userId, payload: t.events.payload, at: t.events.createdAt }).from(t.events)
    .where(and(eq(t.events.kind, 'group_request'), sql`${t.events.payload}->>'groupId' = ${g.id}`, sql`${t.events.createdAt} > now() - interval '1 day'`))
    // In the order they were asked: without it the list came in whatever order the rows lay in the table.
    .orderBy(asc(t.events.createdAt))
  const waiting: string[] = []
  for (const a of asked) {
    const m = members.find((x) => x.userId === a.userId)
    if (!m) continue
    const answered = recent.some((x) => x.kind === 'member_agent' && (x.meta as { from?: string } | null)?.from === m.externalId && x.createdAt > a.at)
    if (!answered) waiting.push(`${who(m.externalId)}'s Impulse (asked ${Math.round((now.getTime() - a.at.getTime()) / 60_000)} minutes ago)`)
  }
  return [
    `## Now\n${when}. Use these when you name a day or a time.`,
    `\n## This group\nName: ${g.name ?? '(not named yet)'}. Members: ${members.map((m) => `${who(m.externalId)}${m.userId ? (m.trusted ? ' (uses Impulse, trusts this group)' : m.declined ? ' (uses Impulse, said no to this group reaching it)' : ' (uses Impulse)') : ''}`).join(', ')}.`,
    `\n## Your notes\n${g.notes ?? '(none)'}`,
    ...(waiting.length ? [`\n## Waiting for an answer from\n${[...new Set(waiting)].join('\n')}`] : []),
    `\n## The chat (oldest first)\n${recent.map((m) => `[${m.createdAt.toISOString().slice(5, 16).replace('T', ' ')}] ${m.direction === 'out' ? 'You' : m.kind === 'member_agent' ? `${who((m.meta as { from?: string })?.from)}'s Impulse` : who((m.meta as { from?: string })?.from)} (id ${m.providerId ?? '-'}): ${m.body ?? ''}`).join('\n')}`,
    ...(due ? [`\n## Due now\nA time set for this group has come: "${due.title}" (id ${due.scheduleId}). What to do: ${due.instructions}\nDo it now, in the chat.${lateLine(due.dueAt)}`] : []),
  ].join('\n')
}

export async function groupTurn(groupId: string, due?: GroupDue) {
  const [g] = await orm().select().from(t.groups).where(eq(t.groups.id, groupId))
  if (!g) return
  const state = { ended: false, sent: 0 }
  await runAgent({
    purpose: 'group',
    model: config.models.main,
    system: GROUP_SYSTEM,
    tools: groupTools(g, state),
    serverTools: [WEB_SEARCH],
    input: await groupContext(g, due),
    effort: 'low',
    maxTurns: 12,
    shouldStop: () => state.ended,
  })
}

/**
 * A member's own agent answers a group's request. If someone joined the
 * group after the request, it must check with its owner again first.
 */
export async function answerGroup(owner: User, groupId: string, askedAt: string, answer: string) {
  const [g] = await orm().select().from(t.groups).where(eq(t.groups.id, groupId))
  if (!g) throw new Error('No such group.')
  const [m] = await orm().select().from(t.groupMembers).where(and(eq(t.groupMembers.groupId, groupId), eq(t.groupMembers.userId, owner.id)))
  if (!m?.trusted) throw new Error('The person does not trust this group any more.')
  if (g.lastJoinAt && g.lastJoinAt > new Date(askedAt)) throw new Error('Someone new joined the group after this was asked: check with the person again before answering.')
  await messages.put({ groupId, channel: g.channel, direction: 'in', kind: 'member_agent', body: answer, meta: { from: m.externalId, userId: owner.id } })
  await wakeGroup(groupId)
}

/** The person said no to the group reaching their Impulse: the group's Impulse learns it and stops waiting. */
export async function declineGroup(owner: User, groupId: string) {
  const [m] = await orm().select().from(t.groupMembers).where(and(eq(t.groupMembers.groupId, groupId), eq(t.groupMembers.userId, owner.id)))
  if (!m) throw new Error('They are not in that group.')
  await setGroupTrust(owner.id, groupId, false)
  const [g] = await orm().select().from(t.groups).where(eq(t.groups.id, groupId))
  await messages.put({ groupId, channel: g!.channel, direction: 'in', kind: 'member_agent', body: `${owner.name?.split(' ')[0] ?? 'This member'} would rather not have this group reach their Impulse, so please ask them here.`, meta: { from: m.externalId, userId: owner.id } })
  await wakeGroup(groupId)
}

/**
 * An emoji as a picture for an iMessage group's photo: Twemoji's image of it
 * (CC-BY 4.0, by Twitter and contributors; credited in docs/requirements.md R11.1).
 */
export function emojiImage(emoji: string): string {
  const cps = [...(emoji.includes('\u200d') ? emoji : emoji.replace(/\ufe0f/g, ''))].map((c) => c.codePointAt(0)!.toString(16))
  return `https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/72x72/${cps.join('-')}.png`
}

/** The groups a person is in, for the Connections page (R11.4). */
export async function groupsOf(userId: string) {
  return orm()
    .select({ id: t.groups.id, name: t.groups.name, trusted: t.groupMembers.trusted, channel: t.groups.channel })
    .from(t.groupMembers)
    .innerJoin(t.groups, eq(t.groups.id, t.groupMembers.groupId))
    .where(eq(t.groupMembers.userId, userId))
}

/** Lets a group reach a person's Impulse, or stops it (declined: the group does not ask again). */
export async function setGroupTrust(userId: string, groupId: string, trusted: boolean) {
  await orm().update(t.groupMembers).set({ trusted, declined: !trusted }).where(and(eq(t.groupMembers.groupId, groupId), eq(t.groupMembers.userId, userId)))
}

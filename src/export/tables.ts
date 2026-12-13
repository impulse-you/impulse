// The export's lists: everything Impulse keeps about the person that comes as a list, one CSV each, organised by
// what a person thinks of, not by how Impulse stores it. Where several stored things are one thing to a person they
// are one list (sign-ins, reminders of every kind, what Impulse remembers, the index of mail and calendar), and
// each entry is one line, with its parts gathered as a person would say them ("Blinkit, a login"). Headers and
// fixed words are plain English. Nothing only the system needs is written: no ids, keys, codes, hashes, tokens,
// flags or bookkeeping times. tests/export.test.ts holds this.
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm'
import { INSTINCT_SOURCE } from '../import/instinct.ts'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { memory, type User } from '../db/repo.ts'
import { ADDED } from '../agent/policy.ts'
import { describeCron } from '../schedule/cron.ts'
import { pages as pageStore, render, type PageRow } from '../pages/pages.ts'
import { pageLink } from '../web/hosts.ts'
import { hideBankCodes } from '../connect/codes.ts'
import { count, csv, type Clock } from './md.ts'
import { CHANNEL_WORDS, tally, type Monthly } from './conversation.ts'
import { entryName } from './zip.ts'
import { catalog } from '../connect/catalog.ts'
import { getObject } from '../storage/r2.ts'
import { mediaUrl } from '../storage/media.ts'
import { extOf } from '../storage/keys.ts'

type File = { path: string; content: string | Uint8Array }
/** Working text made fit to read (words.ts working), with the export's own file names. */
export type Scrub = (s: string) => string
const asIs: Scrub = (s) => s
type Note = Awaited<ReturnType<typeof memory.all>>[number]

/** The service a note was read from, by the name Settings gives it ("Google" for google). */
const accountName = (id: string) => (id === 'google' ? 'Google' : catalog().find((p) => p.id === id)?.name ?? 'other')
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const andList = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '')
/** A span of time as a person says it: "3 minutes", "1 hour and 5 minutes". */
const howLong = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000))
  return m < 60 ? count(m, 'minute') : `${count(Math.floor(m / 60), 'hour')}${m % 60 ? ` and ${count(m % 60, 'minute')}` : ''}`
}

// ---- what-impulse-remembers.csv --------------------------------------------------------------------------------

/** What a note is about, by its kind, as a person would say it after the subject. */
const KIND_WORDS: Record<string, string> = {
  person: 'a person in your life', fact: 'about you', goal: 'a goal of yours', timeline: 'a date', said_once: 'something you said once', rule: 'a house rule',
  preference: 'a preference', pattern: 'a habit', procedure: 'how you like it done', style: 'how you deal with Impulse',
  observation: 'noticed in your mail or calendar',
}

/**
 * How Impulse knows a note, in words: what its basis says (told, inferred, not yet confirmed), and where it came
 * from when that was not their chats (an account it was read from, or one it was noticed in).
 */
export function knownBy(n: { kind: string; basis: string | null; source: string | null; subject: string | null }): string {
  const basis = n.basis === 'said' ? 'You told Impulse' : n.basis === 'inferred' ? 'Impulse inferred it' : n.basis === 'unconfirmed' ? 'Not confirmed yet' : undefined
  let from: string | undefined
  if (n.source === INSTINCT_SOURCE) from = 'brought over from your Instinct export'
  else if (n.source) {
    const [service, , ...account] = n.source.split(':')
    from = `read from your ${accountName(service ?? '')} account${account.length ? ` ${account.join(':')}` : ''}`
  } else if (n.kind === 'observation') {
    const p = n.subject === 'history' || !n.subject ? 'google' : n.subject
    from = `noticed in your ${accountName(p)} account`
  }
  if (basis && from) return `${basis}, ${from}`
  return basis ?? (from ? cap(from) : 'From your chats with Impulse')
}

/** What a note is about: its subject, then what kind of thing it is ("Priya (wife), a person in your life"). */
function about(n: Note): string {
  const kind = KIND_WORDS[n.kind] ?? 'a note'
  // A habit's subject is a key for the code, and an observation's names the account: neither is a word for them.
  const subject = n.kind === 'pattern' || n.kind === 'observation' ? '' : (n.subject?.trim() ?? '')
  return subject ? `${cap(subject)}, ${kind}` : cap(kind)
}

/** Every note Impulse remembers, newest first. The profile is about-you.md, and an old read's summary is never shown. */
export async function memoryCsv(userId: string, notes: Note[], c: Clock, w: Scrub = asIs): Promise<string> {
  const rows = notes
    // Site know-how (how a website works) is Impulse's own working note about the site, not about the person: it
    // is left out, and the README says so.
    .filter((n) => n.kind !== 'profile' && n.kind !== 'summary' && n.kind !== 'howto')
    .map((n) => ({ at: n.updatedAt, cells: [about(n), w(n.text), knownBy(n), c.cell(n.updatedAt)] }))
  for (const f of await memory.forgottenHabits(userId)) rows.push({ at: f.at, cells: ['A habit you asked Impulse to forget', f.text, 'Kept only so Impulse does not learn it again', c.cell(f.at)] })
  rows.sort((a, b) => b.at.getTime() - a.at.getTime() || String(a.cells[0]).localeCompare(String(b.cells[0])) || String(a.cells[1]).localeCompare(String(b.cells[1])))
  return csv(['About', 'What Impulse remembers', 'How Impulse knows it', 'Last changed'], rows.map((r) => r.cells))
}

// ---- things-impulse-did-for-you.csv and reminders-and-routines.csv ---------------------------------------------

/** What a question asked them for, by its kind. */
const QUESTION_WORDS: Record<string, string> = { confirm: 'A yes or no', purchase: 'Your yes to pay', email: 'Your yes to send an email', mail_cleanup: 'Your yes to clean up your mail', share_file: 'Your yes to send a file to a contact', public_photo: 'Your yes to make a page with your photo public' }

const TASK_ENDED: Record<string, string> = { running: 'Still under way', waiting_on_user: 'Waiting for you', done: 'Finished', cancelled: 'Stopped', failed: 'Could not be finished', interrupted: 'Cut short', suggested: 'Suggested by Impulse, not started', dismissed: 'You put it away' }

/**
 * What kind of thing each reminder is, said at the start of when it goes off, in words of its own (never the kind as
 * it is kept). A reminder or a routine says it with its timing alone.
 */
const GOES_OFF: Record<string, string> = {
  watch: 'Impulse keeps an eye on it',
  follow_up: 'Impulse comes back to it',
  brief: 'A summary Impulse sends you',
  anticipate: 'Something Impulse offered to do',
  group: 'For a group chat',
}
/** How a waiting question ended. */
const LOOP_ENDED: Record<string, string> = { answered: 'You answered', let_go: 'Impulse let it go after two days with no answer', replaced: 'Impulse asked again later' }

/** A schedule in words with 12-hour times and its days spelled out ("Every weekday at 19:15" reads "Every Monday, …, Friday at 7:15 PM"). */
export function twelveHour(words: string): string {
  return words
    .replace(/^Every weekday\b/, 'Every Monday, Tuesday, Wednesday, Thursday and Friday')
    .replace(/\b(\d{2}):(\d{2})\b/g, (_a, h: string, m: string) => {
      const n = Number(h)
      return `${n % 12 || 12}${m === '00' ? '' : `:${m}`} ${n < 12 ? 'AM' : 'PM'}`
    })
}

export async function taskFiles(u: User, c: Clock, w: Scrub = asIs): Promise<File[]> {
  const db = orm()
  const [todo, scheds, fired, updates, mornings] = await Promise.all([
    db.select().from(t.tasks).where(eq(t.tasks.userId, u.id)).orderBy(desc(t.tasks.createdAt), asc(t.tasks.title)),
    db.select().from(t.schedules).where(eq(t.schedules.userId, u.id)).orderBy(desc(t.schedules.createdAt), asc(t.schedules.title)),
    db.select({ payload: t.events.payload }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'timer'))),
    db.select().from(t.taskUpdates).where(eq(t.taskUpdates.userId, u.id)).orderBy(asc(t.taskUpdates.at)),
    db.select().from(t.briefs).where(eq(t.briefs.userId, u.id)).orderBy(desc(t.briefs.day)),
  ])
  const clean = (s: string | null | undefined) => (s ? w(hideBankCodes(s)) : '')
  const sentence = (s: string) => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)
  const tasks = csv(['Asked on', 'Asked through', 'What you asked for', 'How it went', 'How it ended', 'Last changed'], todo.map((k) => {
    // Lines a task wrote for itself ("[paused at …]") are the app's own bookkeeping. What the person added is kept.
    const went = (k.notes ?? '').split('\n').filter((l) => l.trim() && (!l.startsWith('[') || l.startsWith(ADDED)))
      .map((l) => (l.startsWith(ADDED) ? `You added this. ${cap(l.slice(ADDED.length).trim())}` : l))
    if (k.status === 'waiting_on_user' && k.waitingFor) went.push(`Waiting on you for ${k.waitingFor}`)
    if (k.nudgedAt) went.push(`Impulse reminded you about it on ${c.cell(k.nudgedAt)}`)
    const ended = TASK_ENDED[k.status] ?? 'Ended'
    return [c.cell(k.createdAt), k.channel ? (CHANNEL_WORDS[k.channel] ?? 'Another app') : '', clean([sentence(k.title), k.instructions ?? ''].filter(Boolean).join(' ')), clean(went.join('\n')), clean(k.result ? `${ended}. ${k.result}` : `${ended}.`), c.cell(k.updatedAt)]
  }))
  // How many times each went off, from what was kept of it going off (a reminder's moment is kept, not its count).
  const times = new Map<string, number>()
  for (const e of fired) {
    const id = (e.payload as { scheduleId?: unknown }).scheduleId
    if (typeof id === 'string') times.set(id, (times.get(id) ?? 0) + 1)
  }
  const reminders = csv(['Reminder', 'Set up on', 'What Impulse does', 'When it goes off', 'Where it stands', 'Last went off', 'Times it went off'], scheds.map((s) => {
    const p = (s.payload ?? {}) as { instructions?: unknown; on?: string; lat?: number; lon?: number; radius?: number; mail?: { from?: string; until?: number } }
    // The place they named, as the map point and distance they gave it, and who a mail wait is watching for.
    const spot = typeof p.lat === 'number' && typeof p.lon === 'number' ? `, within ${p.radius ?? 150} metres of ${p.lat}, ${p.lon}` : ''
    const when = s.kind === 'place' ? `Each time you ${p.on === 'leave' ? 'leave' : 'arrive at'} this place${spot}`
      : s.kind === 'mail' ? `While waiting for an email${p.mail?.from ? ` from ${p.mail.from}` : ''}${p.mail?.until ? `, until ${c.cell(new Date(p.mail.until))}` : ''}`
      : [GOES_OFF[s.kind], s.cron ? twelveHour(describeCron(s.cron) ?? 'Repeats on a set schedule') : s.nextRunAt ?? s.lastRunAt ? `Once, on ${c.cell(s.nextRunAt ?? s.lastRunAt)}` : 'Once']
        .filter(Boolean).map((x, i) => (i ? x!.charAt(0).toLowerCase() + x!.slice(1) : x)).join(', ')
    const stands = s.active ? (s.cron || s.kind === 'place' || s.kind === 'mail' ? 'Running' : 'Waiting to go off') : !s.cron && s.lastRunAt ? 'Finished' : 'Stopped'
    return [clean(s.title), c.cell(s.createdAt), typeof p.instructions === 'string' ? clean(p.instructions) : '', when, s.active && s.cron && s.nextRunAt ? `${stands}, next on ${c.cell(s.nextRunAt)}` : stands, c.cell(s.lastRunAt), times.get(s.id) ?? 0]
  }))
  // What Impulse asked them to decide, with their recorded yes or no, and what it waited on them for outside a
  // task (an address, a choice), with how that ended. One list, oldest first: both are Impulse asking them.
  const [asked, waited] = await Promise.all([
    db.select({ text: t.questions.text, kind: t.questions.kind, answer: t.questions.answer, answeredAt: t.questions.answeredAt, createdAt: t.questions.createdAt }).from(t.questions).where(eq(t.questions.userId, u.id)),
    db.select().from(t.openLoops).where(eq(t.openLoops.userId, u.id)),
  ])
  const decisions = csv(['Asked on', 'Where Impulse asked', 'What Impulse asked you', 'Your answer'], [
    ...asked.map((x) => ({ at: x.createdAt, cells: [
      c.cell(x.createdAt), '',
      clean(`${QUESTION_WORDS[x.kind] ?? 'A question'}. ${x.text}`),
      x.answer === null ? 'Not answered' : `${x.answer ? 'Yes' : 'No'}${x.answeredAt ? `, on ${c.cell(x.answeredAt)}` : ''}`,
    ] })),
    ...waited.map((l) => ({ at: l.openedAt, cells: [
      c.cell(l.openedAt),
      l.channel ? (CHANNEL_WORDS[l.channel] ?? 'Another app') : '',
      clean(`Impulse needed ${l.need}, for ${l.about}.`),
      [
        l.closedAt ? `${LOOP_ENDED[l.outcome ?? ''] ?? 'It was closed'}, on ${c.cell(l.closedAt)}` : 'Still waiting for you',
        l.nudgedAt ? `Impulse reminded you on ${c.cell(l.nudgedAt)}` : '',
      ].filter(Boolean).join('. '),
    ] })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime()).map((x) => x.cells))
  // What each task's page showed (shared/task.ts): why, the steps suggested, what Impulse offered to do, and its
  // decisions and updates with where each came from.
  const byTask = new Map<string, string[]>()
  for (const x of updates) byTask.set(x.taskId, [...(byTask.get(x.taskId) ?? []), `${sentence(x.text)}${x.sourceLabel ? ` (${x.sourceLabel}, ${c.cell(x.at)})` : ` (${c.cell(x.at)})`}`])
  const paged = todo.filter((k) => k.why || k.offer || byTask.has(k.id) || (Array.isArray(k.steps) && k.steps.length))
  const pagesOfTasks = csv(['Task', 'Why', 'Steps suggested', 'What Impulse offered to do', 'Decisions and updates', 'Noticed on'], paged.map((k) => [
    clean(sentence(k.title)),
    clean(k.why),
    clean((Array.isArray(k.steps) ? (k.steps as Array<{ text?: unknown }>) : []).map((s) => String(s?.text ?? '')).filter(Boolean).map(sentence).join('\n')),
    clean(k.offer),
    clean((byTask.get(k.id) ?? []).join('\n')),
    k.noticedAt ? c.cell(k.noticedAt) : '',
  ]))
  // The morning briefs of the last two weeks (brief/brief.ts): how the day looked and what each held.
  const said = mornings.filter((m) => m.items)
  const briefsFile = csv(['Day', 'How the day looked', 'What it held', 'Where it stands'], said.map((m) => {
    const held = (m.items ?? {}) as { headline?: string; items?: Array<{ title?: string; why?: string }> }
    return [m.day, clean(held.headline ?? ''), clean((held.items ?? []).map((i) => sentence(`${i.title ?? ''}. ${i.why ?? ''}`)).join('\n')), m.state === 'sent' ? `Sent ${c.cell(m.sentAt ?? m.createdAt)}` : m.state === 'skipped' ? 'Not sent' : 'Waiting for the morning']
  }))
  return [{ path: 'things-impulse-did-for-you.csv', content: tasks }, { path: 'reminders-and-routines.csv', content: reminders }, { path: 'your-decisions.csv', content: decisions }, ...(paged.length ? [{ path: 'task-pages.csv', content: pagesOfTasks }] : []), ...(said.length ? [{ path: 'morning-briefs.csv', content: briefsFile }] : [])]
}

// ---- purchases-and-bookings.csv --------------------------------------------------------------------------------

const ORDER_STATUS: Record<string, string> = { placed: 'Ordered', delivered: 'It arrived', cancelled: 'Called off', returned: 'Sent back', refund_promised: 'A refund was promised', refunded: 'The money came back' }

export async function ordersCsv(u: User, c: Clock): Promise<string> {
  const bought = await orm().select().from(t.orders).where(eq(t.orders.userId, u.id)).orderBy(desc(t.orders.orderedAt))
  return csv(['Ordered on', 'What', 'From', 'Price paid', 'Where it stands', 'Return or cancel by', 'How Impulse knows it'], bought.map((o) => [
    c.cell(o.orderedAt),
    [o.quantity && o.quantity > 1 ? `${o.quantity} × ${o.item}` : o.item, o.variant].filter(Boolean).join(', '),
    [o.seller, o.reference ? `order ${o.reference}` : ''].filter(Boolean).join(', '),
    o.total,
    [
      ORDER_STATUS[o.status] ?? 'Ordered',
      o.refund ? `refund of ${o.refund}${o.refundBy ? ` promised by ${o.refundBy}` : ''}` : '',
      o.offeredAt ? `Impulse offered a reminder before the window closes on ${c.cell(o.offeredAt)}` : '',
      o.chasedAt ? `Impulse raised the late refund with you on ${c.cell(o.chasedAt)}` : '',
    ].filter(Boolean).join(', '),
    [o.returnBy ? `Return by ${o.returnBy}` : '', o.cancelBy ? `cancel by ${o.cancelBy}` : ''].filter(Boolean).join(', '),
    o.source === 'task' ? 'Impulse placed it for you' : 'Read in your order emails',
  ]))
}

// ---- trusted-people.csv ---------------------------------------------------------------------------------------

/**
 * Each person whose Impulse theirs is connected with, by name and number, with what each side may share. A request
 * to someone not on Impulse yet is listed too, by the number they gave. What the two Impulses wrote to each other is
 * in the conversation (conversation.ts), a section for each person.
 */
export async function peopleFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const [links, said] = await Promise.all([
    db.select().from(t.connections).where(or(eq(t.connections.fromUserId, u.id), eq(t.connections.toUserId, u.id))).orderBy(asc(t.connections.createdAt)),
    db.select({ fromUserId: t.agentMessages.fromUserId, toUserId: t.agentMessages.toUserId, createdAt: t.agentMessages.createdAt }).from(t.agentMessages).where(or(eq(t.agentMessages.fromUserId, u.id), eq(t.agentMessages.toUserId, u.id))).orderBy(asc(t.agentMessages.createdAt)),
  ])
  const others = [...new Set(links.flatMap((l) => [l.fromUserId, l.toUserId]))].filter((id): id is string => !!id && id !== u.id)
  const found = others.length ? await db.select({ id: t.users.id, name: t.users.name, phone: t.users.phone, status: t.users.status }).from(t.users).where(inArray(t.users.id, others)) : []
  const names = new Map(found.map((r) => [r.id, r.status === 'deleted' ? 'Deleted account' : (r.name ?? 'Someone without a name yet')]))
  // Their number is the one this person gave Impulse to connect with them (a deleted account's is gone).
  const numbers = new Map(found.filter((r) => r.status !== 'deleted').map((r) => [r.id, r.phone]))
  const asked = new Map(links.filter((l) => l.fromUserId === u.id && l.toPhone && l.toUserId).map((l) => [l.toUserId!, l.toPhone!]))
  const people = [...new Set(links.map((l) => (l.fromUserId === u.id ? l.toUserId : l.fromUserId)).filter((x): x is string => !!x))]
  const rows = people.map((id) => {
    const mine = links.filter((l) => l.fromUserId === u.id && l.toUserId === id).at(-1)
    const theirs = links.filter((l) => l.fromUserId === id && l.toUserId === u.id).at(-1)
    const first = [mine, theirs].filter(Boolean).map((l) => l!.createdAt).sort((a, b) => a.getTime() - b.getTime())[0]!
    const state = mine?.status === 'blocked' ? 'You blocked them' : mine?.status === 'active' && theirs?.status === 'active' ? 'Connected' : 'Asked to connect'
    const last = said.filter((m) => m.fromUserId === id || m.toUserId === id).at(-1)
    return { at: first, cells: [names.get(id) ?? 'Someone', numbers.get(id) ?? asked.get(id) ?? '', state, c.cell(first), c.cell(last?.createdAt), mine?.grantText ?? '', theirs?.grantText ?? ''] }
  })
  // A request to a number not on Impulse yet: each one on its own, as it was asked.
  for (const l of links.filter((l) => l.fromUserId === u.id && !l.toUserId)) {
    rows.push({ at: l.createdAt, cells: ['Someone not on Impulse yet', l.toPhone ?? '', l.status === 'blocked' ? 'You blocked them' : 'Asked to connect, and they have not joined yet', c.cell(l.createdAt), '', l.grantText ?? '', ''] })
  }
  rows.sort((a, b) => a.at.getTime() - b.at.getTime())
  // The contacts they connected from their phone in the Impulse app (people/phonebook.ts), if they did.
  const book = await db.select({ name: t.phoneContacts.name, phone: t.phoneContacts.phone, syncedAt: t.phoneContacts.syncedAt }).from(t.phoneContacts).where(eq(t.phoneContacts.userId, u.id)).orderBy(asc(t.phoneContacts.name), asc(t.phoneContacts.phone))
  return [
    { path: 'trusted-people.csv', content: csv(['Name', 'Their number', 'Where things stand', 'Since', 'Last message', 'What your Impulse may share', 'What theirs may share'], rows.map((r) => r.cells)) },
    ...(book.length ? [{ path: 'contacts-from-your-phone.csv', content: csv(['Name', 'Number', 'Last read from your phone'], book.map((b) => [b.name, b.phone, c.cell(b.syncedAt)])) }] : []),
  ]
}

// ---- browser-use.csv and monthly-summary.csv -------------------------------------------------------------------

/** Each count of the monthly summary: its words and unit, in the order they are listed. */
const USAGE: Array<{ key: (k: string) => boolean; label: (k: string) => string; unit: string }> = [
  { key: (k) => k.startsWith('messages:'), label: (k) => `Messages on ${CHANNEL_WORDS[k.slice(9)] ?? 'another app'}`, unit: 'Messages' },
  { key: (k) => k.startsWith('group:'), label: (k) => `Messages in group chats on ${CHANNEL_WORDS[k.slice(6)] ?? 'another app'}`, unit: 'Messages' },
  { key: (k) => k === 'calls', label: () => 'Calls', unit: 'Calls' },
  { key: (k) => k === 'call-time', label: () => 'Time on calls', unit: 'Seconds' },
  { key: (k) => k === 'tasks', label: () => 'Things you asked Impulse to do', unit: 'Tasks' },
  { key: (k) => k === 'reminders', label: () => 'Reminders and check-ins that went off', unit: 'Times' },
  { key: (k) => k === 'browser', label: () => 'Times Impulse used your browser', unit: 'Times' },
  { key: (k) => k === 'browser-time', label: () => 'Time in your browser', unit: 'Seconds' },
  { key: (k) => k === 'peers', label: () => "Messages to other people's Impulse", unit: 'Messages' },
]

export async function activityFiles(u: User, c: Clock, monthly: Monthly, callMinutes: Map<string, number>, w: Scrub = asIs): Promise<File[]> {
  const db = orm()
  const [browsing, started, fired, toPeers] = await Promise.all([
    db.select().from(t.browserSessions).where(eq(t.browserSessions.userId, u.id)).orderBy(asc(t.browserSessions.startedAt)),
    db.select({ at: t.tasks.createdAt }).from(t.tasks).where(eq(t.tasks.userId, u.id)),
    db.select({ at: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'timer'))),
    db.select({ at: t.agentMessages.createdAt }).from(t.agentMessages).where(eq(t.agentMessages.fromUserId, u.id)),
  ])
  for (const s of browsing) {
    const month = c.month(s.startedAt)
    tally(monthly, month, 'browser', c.ymd(s.startedAt))
    if (s.endedAt) tally(monthly, month, 'browser-time', c.ymd(s.startedAt), Math.max(0, Math.round((s.endedAt.getTime() - s.startedAt.getTime()) / 1000)))
  }
  for (const k of started) tally(monthly, c.month(k.at), 'tasks', c.ymd(k.at))
  for (const e of fired) tally(monthly, c.month(e.at), 'reminders', c.ymd(e.at))
  for (const m of toPeers) tally(monthly, c.month(m.at), 'peers', c.ymd(m.at))
  // Time on calls is counted in seconds, on the days the calls were (conversation.ts counts minutes by month).
  for (const [month, mins] of callMinutes) {
    const calls = monthly.get(month)?.get('calls')
    if (calls) monthly.get(month)!.set('call-time', { n: Math.round(mins * 60), days: calls.days })
  }
  const sessions = csv(['When', 'How long', 'For'], browsing.map((s) => [
    s.endedAt ? `${c.cell(s.startedAt)} to ${c.cell(s.endedAt)}` : `From ${c.cell(s.startedAt)}, with no end kept`,
    s.endedAt ? howLong(s.endedAt.getTime() - s.startedAt.getTime()) : '',
    s.title ? w(s.title) : 'A task',
  ]))
  const rows: unknown[][] = []
  for (const month of [...monthly.keys()].sort()) {
    const byWhat = monthly.get(month)!
    for (const use of USAGE) for (const what of [...byWhat.keys()].filter(use.key).sort()) {
      const e = byWhat.get(what)!
      rows.push([month, use.label(what), e.n, use.unit, e.days.size])
    }
  }
  return [{ path: 'browser-use.csv', content: sessions }, { path: 'monthly-summary.csv', content: csv(['Month', 'What', 'Amount', 'Counted in', 'Days active'], rows) }]
}

// ---- your-pages/ and your-pages.csv ----------------------------------------------------------------------------

/** Each page as files/your-pages/<title>/index.html (and what people entered on it beside it), and your-pages.csv. */
export async function pageFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const made = await db.select().from(t.pages).where(eq(t.pages.userId, u.id)).orderBy(asc(t.pages.createdAt))
  const entered = new Map(made.length ? (await db.select({ id: t.pageData.pageId, data: t.pageData.data }).from(t.pageData).where(inArray(t.pageData.pageId, made.map((p) => p.id)))).map((r) => [r.id, r.data]) : [])
  const taken = new Set<string>()
  const files: File[] = []
  const rows: unknown[][] = []
  for (const p of made) {
    const folder = `files/your-pages/${entryName(p.title, taken)}`
    const drawn = await pageHtml(p, u.timeZone)
    const html = drawn?.html
    if (html) files.push({ path: `${folder}/index.html`, content: html })
    // Its pictures beside it, so the page opens whole with no link to the app (a signed link stops working).
    for (const [name, data] of drawn?.pictures ?? []) files.push({ path: `${folder}/${name}`, content: data })
    if (entered.has(p.id)) files.push({ path: `${folder}/entered.json`, content: JSON.stringify(entered.get(p.id), null, 2) + '\n' })
    rows.push([
      [p.title, p.summary, p.kind === 'guide' ? 'A hotel guide' : p.kind === 'doc' ? 'A doc, each line with where it came from' : '', p.madeFor ? `Made for ${p.madeFor}` : ''].filter(Boolean).map((s) => s!.replace(/[.\s]+$/, '')).join('. '),
      html ? `${folder}/index.html` : 'No longer kept',
      [
        p.isPublic ? (p.publicUntil ? `Anyone with the link until ${c.day(p.publicUntil)}, then only you` : 'Anyone with the link') : 'Only you',
        p.dataLocked ? 'and only you can change what is entered on it' : '',
        `at ${pageLink(p)}`,
      ].filter(Boolean).join(', '),
      c.cell(p.createdAt),
      c.cell(p.updatedAt),
      entered.has(p.id) ? `${folder}/entered.json` : '',
    ])
  }
  files.push({ path: 'your-pages.csv', content: csv(['Page', 'Open it', 'Who can open it', 'Made on', 'Last changed', 'What people entered'], rows) })
  return files
}

/**
 * The page as it is opened, with each of its pictures named in its own folder (picture-1.jpg, …) instead of at the
 * app's signed address, wherever the page names one (its top picture, a guide's photos, the card's picture).
 * A picture no longer kept is left as it was.
 */
async function pageHtml(p: PageRow, timeZone: string): Promise<{ html: string; pictures: Array<[string, Uint8Array]> } | undefined> {
  const stored = await pageStore.html(p)
  if (stored === undefined) return undefined
  const keys = new Map<string, string>()
  const local = (key: string) => {
    if (!keys.has(key)) keys.set(key, `picture-${keys.size + 1}.${extOf(key, 'jpg')}`)
    return keys.get(key)!
  }
  let html: string
  try {
    html = render(p, stored, { timeZone, map: null, ...(p.imageKey ? { picture: local(p.imageKey) } : {}), pictures: local })
  } catch {
    return { html: stored, pictures: [] }
  }
  const pictures: Array<[string, Uint8Array]> = []
  for (const [key, name] of keys) {
    const got = await getObject(key).catch(() => undefined)
    if (!got) {
      html = html.split(`"${name}"`).join(`"${mediaUrl(key)}"`)
      continue
    }
    pictures.push([name, got.data])
    // The card's picture (og:image) is written at its signed address by the page's head: it too points here.
    html = html.split(mediaUrl(key)).join(name)
  }
  return { html, pictures }
}

// ---- mail-and-calendar-index.csv -------------------------------------------------------------------------------

/** Gmail's own marks on a kept mail, in words. Its other labels (and every label's id) say nothing to a person. */
const MAIL_MARKS: Array<[string, string]> = [['STARRED', 'starred'], ['IMPORTANT', 'marked important'], ['UNREAD', 'not read yet']]

/**
 * The copies of mail and calendar Impulse keeps, and the mail that arrived while Impulse waited for it, as one index
 * by date: what each is, is in the words, not in separate lists. A mail's snippet column is left out of the copies:
 * keepCopies (connect/mailsync.ts) never writes it. Mail Impulse was waiting for keeps a few of its words with it.
 */
export async function connectionFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const [mail, events, replies] = await Promise.all([
    db.select({ at: t.googleMail.at, subject: t.googleMail.subject, sender: t.googleMail.sender, account: t.googleMail.account, labels: t.googleMail.labels }).from(t.googleMail).where(eq(t.googleMail.userId, u.id)),
    db.select({ starts: t.googleEvents.starts, ends: t.googleEvents.ends, allDay: t.googleEvents.allDay, title: t.googleEvents.title, location: t.googleEvents.location, status: t.googleEvents.status, account: t.googleEvents.account }).from(t.googleEvents).where(eq(t.googleEvents.userId, u.id)),
    db.select({ payload: t.events.payload, createdAt: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'mail_reply'))),
  ])
  // An all-day event keeps its dates as midnight UTC, so it is written as days, the last one included.
  const day = (d: Date) => d.toISOString().slice(0, 10)
  const marks = (labels: string[] | null) => MAIL_MARKS.filter(([l]) => labels?.includes(l)).map(([, w]) => w)
  const index = [
    ...mail.map((m) => ({ at: m.at, cells: [c.cell(m.at), '', m.subject, m.sender, ['An email', ...marks(m.labels)].join(', '), '', m.account] })),
    ...events.map((e) => ({
      at: e.starts,
      cells: [
        e.allDay ? day(e.starts) : c.cell(e.starts),
        e.allDay ? day(new Date(e.ends.getTime() - 86400_000)) : c.cell(e.ends),
        e.title, e.location ?? '',
        `${e.allDay ? 'An all-day event' : 'An event'}${e.status === 'tentative' ? ', not yet confirmed' : e.status === 'cancelled' ? ', called off' : ''}`,
        '',
        e.account,
      ],
    })),
    ...replies.flatMap((r) => {
      const p = r.payload as { about?: string; account?: string; mail?: Array<{ from?: string; subject?: string; snippet?: string }> }
      return (p.mail ?? []).map((m) => ({
        at: r.createdAt,
        cells: [c.cell(r.createdAt), '', m.subject ?? '', m.from ?? '', `An email Impulse was waiting for${p.about ? `, about ${p.about}` : ''}`, m.snippet ?? '', p.account ?? ''],
      }))
    }),
  ].sort((a, b) => a.at.getTime() - b.at.getTime())
  return [{ path: 'mail-and-calendar-index.csv', content: csv(['When', 'Until', 'What', 'From or at', 'What it is', 'Words Impulse kept', 'In your account'], index.map((r) => r.cells)) }]
}

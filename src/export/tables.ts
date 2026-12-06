// The export's lists: everything Impulse keeps about the person that comes as a list, one CSV each, organised by
// what a person thinks of, not by how Impulse stores it. Where several stored things are one thing to a person they
// are one list (sign-ins, reminders of every kind, what Impulse remembers, the index of mail and calendar), and
// each entry is one line, with its parts gathered as a person would say them ("Blinkit, a login"). Headers and
// fixed words are plain English. Nothing only the system needs is written: no ids, keys, codes, hashes, tokens,
// flags or bookkeeping times. tests/export.test.ts holds this.
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { memory, type User } from '../db/repo.ts'
import { ADDED } from '../agent/policy.ts'
import { describeCron } from '../schedule/cron.ts'
import { SCHEDULE_KINDS } from '../schedule/list.ts'
import { pages as pageStore, render, type PageRow } from '../pages/pages.ts'
import { pageLink } from '../web/hosts.ts'
import { servicesOf, type Service } from '../connect/oauth.ts'
import { catalog } from '../connect/catalog.ts'
import { hideBankCodes } from '../connect/codes.ts'
import { count, csv, type Clock } from './md.ts'
import { CHANNEL_WORDS, tally, type Monthly } from './conversation.ts'
import { entryName } from './zip.ts'

type File = { path: string; content: string }
type Note = Awaited<ReturnType<typeof memory.all>>[number]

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
  howto: 'how Impulse uses a website', observation: 'noticed in your mail or calendar',
}

/**
 * How Impulse knows a note, in words: what its basis says (told, inferred, not yet confirmed), and where it came
 * from when that was not their chats (an account it was read from, or one it was noticed in).
 */
export function knownBy(n: { kind: string; basis: string | null; source: string | null; subject: string | null }): string {
  const basis = n.basis === 'said' ? 'You told Impulse' : n.basis === 'inferred' ? 'Impulse inferred it' : n.basis === 'unconfirmed' ? 'Not confirmed yet' : undefined
  let from: string | undefined
  if (n.source) {
    const [service, , ...account] = n.source.split(':')
    from = `read from your ${service === 'google' ? 'Google' : cap(service ?? '')} account${account.length ? ` ${account.join(':')}` : ''}`
  } else if (n.kind === 'observation') {
    const p = n.subject === 'history' || !n.subject ? 'google' : n.subject
    from = `noticed in your ${p === 'google' ? 'Google' : cap(p)} account`
  }
  if (basis && from) return `${basis}, ${from}`
  return basis ?? (from ? cap(from) : 'From your chats with Impulse')
}

/** What a note is about: its subject, then what kind of thing it is ("Priya (wife), a person in your life"). */
function about(n: Note): string {
  const kind = KIND_WORDS[n.kind] ?? n.kind.replace(/_/g, ' ')
  // A habit's subject is a key for the code, and an observation's names the account: neither is a word for them.
  const subject = n.kind === 'pattern' || n.kind === 'observation' ? '' : (n.subject?.trim() ?? '')
  return subject ? `${cap(subject)}, ${kind}` : cap(kind)
}

/** Every note Impulse remembers, newest first. The profile is about-you.md, and an old read's summary is never shown. */
export async function memoryCsv(userId: string, notes: Note[], c: Clock): Promise<string> {
  const rows = notes
    .filter((n) => n.kind !== 'profile' && n.kind !== 'summary')
    .map((n) => ({ at: n.updatedAt, cells: [about(n), n.text, knownBy(n), c.cell(n.updatedAt)] }))
  for (const f of await memory.forgottenHabits(userId)) rows.push({ at: f.at, cells: ['A habit you asked Impulse to forget', f.text, 'Kept only so Impulse does not learn it again', c.cell(f.at)] })
  rows.sort((a, b) => b.at.getTime() - a.at.getTime() || String(a.cells[0]).localeCompare(String(b.cells[0])) || String(a.cells[1]).localeCompare(String(b.cells[1])))
  return csv(['About', 'What Impulse remembers', 'How Impulse knows it', 'Last changed'], rows.map((r) => r.cells))
}

// ---- things-impulse-did-for-you.csv and reminders-and-routines.csv ---------------------------------------------

/** What a question asked them for, by its kind. */
const QUESTION_WORDS: Record<string, string> = { confirm: 'A yes or no', purchase: 'Your yes to pay', email: 'Your yes to send an email', mail_cleanup: 'Your yes to clean up your mail', share_file: 'Your yes to send a file to a contact', public_photo: 'Your yes to make a page with your photo public' }

const TASK_ENDED: Record<string, string> = { running: 'Still under way', waiting_on_user: 'Waiting for you', done: 'Done', cancelled: 'Stopped', failed: 'Could not be finished', interrupted: 'Interrupted' }

/** A schedule in words with 12-hour times and its days spelled out ("Every weekday at 19:15" reads "Every Monday, …, Friday at 7:15 PM"). */
export function twelveHour(words: string): string {
  return words
    .replace(/^Every weekday\b/, 'Every Monday, Tuesday, Wednesday, Thursday and Friday')
    .replace(/\b(\d{2}):(\d{2})\b/g, (_a, h: string, m: string) => {
      const n = Number(h)
      return `${n % 12 || 12}${m === '00' ? '' : `:${m}`} ${n < 12 ? 'AM' : 'PM'}`
    })
}

export async function taskFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const [todo, scheds, fired] = await Promise.all([
    db.select().from(t.tasks).where(eq(t.tasks.userId, u.id)).orderBy(desc(t.tasks.createdAt), asc(t.tasks.title)),
    db.select().from(t.schedules).where(eq(t.schedules.userId, u.id)).orderBy(desc(t.schedules.createdAt), asc(t.schedules.title)),
    db.select({ payload: t.events.payload }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'timer'))),
  ])
  const clean = (s: string | null | undefined) => (s ? hideBankCodes(s) : '')
  const sentence = (s: string) => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)
  const tasks = csv(['Asked on', 'Asked through', 'What you asked for', 'How it went', 'How it ended', 'Last changed'], todo.map((k) => {
    // Lines a task wrote for itself ("[paused at …]") are the app's own bookkeeping. What the person added is kept.
    const went = (k.notes ?? '').split('\n').filter((l) => l.trim() && (!l.startsWith('[') || l.startsWith(ADDED)))
      .map((l) => (l.startsWith(ADDED) ? `You added this. ${cap(l.slice(ADDED.length).trim())}` : l))
    if (k.status === 'waiting_on_user' && k.waitingFor) went.push(`Waiting on you for ${k.waitingFor}`)
    const ended = TASK_ENDED[k.status] ?? cap(k.status.replace(/_/g, ' '))
    return [c.cell(k.createdAt), k.channel ? (CHANNEL_WORDS[k.channel] ?? cap(k.channel)) : '', clean([sentence(k.title), k.instructions ?? ''].filter(Boolean).join(' ')), clean(went.join('\n')), clean(k.result ? `${ended}. ${k.result}` : `${ended}.`), c.cell(k.updatedAt)]
  }))
  // How many times each went off, from what was kept of it going off (a reminder's moment is kept, not its count).
  const times = new Map<string, number>()
  for (const e of fired) {
    const id = (e.payload as { scheduleId?: unknown }).scheduleId
    if (typeof id === 'string') times.set(id, (times.get(id) ?? 0) + 1)
  }
  const reminders = csv(['Reminder', 'What Impulse does', 'When it goes off', 'Where it stands', 'Last went off', 'Times it went off'], scheds.map((s) => {
    const p = (s.payload ?? {}) as { instructions?: unknown; on?: string; lat?: number; lon?: number; radius?: number; mail?: { from?: string; until?: number } }
    const kind = (SCHEDULE_KINDS[s.kind] ?? 'Scheduled').toLowerCase()
    // The place they named, as the map point and distance they gave it, and who a mail wait is watching for.
    const spot = typeof p.lat === 'number' && typeof p.lon === 'number' ? `, within ${p.radius ?? 150} metres of ${p.lat}, ${p.lon}` : ''
    const when = s.kind === 'place' ? `Each time you ${p.on === 'leave' ? 'leave' : 'arrive at'} this place${spot}`
      : s.kind === 'mail' ? `While waiting for an email${p.mail?.from ? ` from ${p.mail.from}` : ''}${p.mail?.until ? `, until ${c.cell(new Date(p.mail.until))}` : ''}`
      : s.cron ? twelveHour(describeCron(s.cron) ?? 'Repeats on a set schedule')
      : s.nextRunAt ?? s.lastRunAt ? `Once, on ${c.cell(s.nextRunAt ?? s.lastRunAt)}` : 'Once'
    const stands = s.active ? (s.cron || s.kind === 'place' || s.kind === 'mail' ? 'Running' : 'Waiting to go off') : !s.cron && s.lastRunAt ? 'Finished' : 'Stopped'
    return [`${s.title} (${kind})`, typeof p.instructions === 'string' ? clean(p.instructions) : '', when, s.active && s.cron && s.nextRunAt ? `${stands}, next on ${c.cell(s.nextRunAt)}` : stands, c.cell(s.lastRunAt), times.get(s.id) ?? 0]
  }))
  // What Impulse asked them to decide, and what they answered: their recorded yes or no for each.
  const asked = await db.select({ text: t.questions.text, kind: t.questions.kind, answer: t.questions.answer, answeredAt: t.questions.answeredAt, createdAt: t.questions.createdAt }).from(t.questions).where(eq(t.questions.userId, u.id)).orderBy(asc(t.questions.createdAt))
  const decisions = csv(['Asked on', 'What Impulse asked you', 'Your answer'], asked.map((x) => [
    c.cell(x.createdAt),
    clean(`${QUESTION_WORDS[x.kind] ?? 'A question'}. ${x.text}`),
    x.answer === null ? 'Not answered' : `${x.answer ? 'Yes' : 'No'}${x.answeredAt ? `, on ${c.cell(x.answeredAt)}` : ''}`,
  ]))
  return [{ path: 'things-impulse-did-for-you.csv', content: tasks }, { path: 'reminders-and-routines.csv', content: reminders }, { path: 'your-decisions.csv', content: decisions }]
}

// ---- purchases-and-bookings.csv --------------------------------------------------------------------------------

const ORDER_STATUS: Record<string, string> = { placed: 'Placed', delivered: 'Delivered', cancelled: 'Cancelled', returned: 'Returned', refund_promised: 'Refund promised', refunded: 'Refunded' }

export async function ordersCsv(u: User, c: Clock): Promise<string> {
  const bought = await orm().select().from(t.orders).where(eq(t.orders.userId, u.id)).orderBy(desc(t.orders.orderedAt))
  return csv(['Ordered on', 'What', 'From', 'Price paid', 'Where it stands', 'Return or cancel by', 'How Impulse knows it'], bought.map((o) => [
    c.cell(o.orderedAt),
    [o.quantity && o.quantity > 1 ? `${o.quantity} × ${o.item}` : o.item, o.variant].filter(Boolean).join(', '),
    [o.seller, o.reference ? `order ${o.reference}` : ''].filter(Boolean).join(', '),
    o.total,
    [ORDER_STATUS[o.status] ?? cap(o.status.replace(/_/g, ' ')), o.refund ? `refund of ${o.refund}${o.refundBy ? ` promised by ${o.refundBy}` : ''}` : ''].filter(Boolean).join(', '),
    [o.returnBy ? `Return by ${o.returnBy}` : '', o.cancelBy ? `cancel by ${o.cancelBy}` : ''].filter(Boolean).join(', '),
    o.source === 'task' ? 'Impulse placed it for you' : 'Read in your order emails',
  ]))
}

// ---- trusted-people.csv and messages-between-impulses.csv ------------------------------------------------------

export async function peopleFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const links = await db.select().from(t.connections).where(or(eq(t.connections.fromUserId, u.id), eq(t.connections.toUserId, u.id))).orderBy(asc(t.connections.createdAt))
  const said = await db.select().from(t.agentMessages).where(or(eq(t.agentMessages.fromUserId, u.id), eq(t.agentMessages.toUserId, u.id))).orderBy(asc(t.agentMessages.createdAt))
  const others = [...new Set([...links.flatMap((l) => [l.fromUserId, l.toUserId]), ...said.flatMap((m) => [m.fromUserId, m.toUserId])])].filter((id): id is string => !!id && id !== u.id)
  const found = others.length ? await db.select({ id: t.users.id, name: t.users.name, phone: t.users.phone, status: t.users.status }).from(t.users).where(inArray(t.users.id, others)) : []
  const names = new Map(found.map((r) => [r.id, r.status === 'deleted' ? 'Deleted account' : (r.name ?? 'Someone without a name yet')]))
  // Their number is the one this person gave Impulse to connect with them (a deleted account's is gone).
  const numbers = new Map(found.filter((r) => r.status !== 'deleted').map((r) => [r.id, r.phone]))
  const asked = new Map(links.filter((l) => l.fromUserId === u.id && l.toPhone).map((l) => [l.toUserId ?? '', l.toPhone!]))
  const people = [...new Set(links.map((l) => (l.fromUserId === u.id ? l.toUserId : l.fromUserId)).filter((x): x is string => !!x))]
  const trusted = csv(['Name', 'Their number', 'Where things stand', 'Since', 'Last message', 'What your Impulse may share', 'What theirs may share'], people.map((id) => {
    const mine = links.filter((l) => l.fromUserId === u.id && l.toUserId === id).at(-1)
    const theirs = links.filter((l) => l.fromUserId === id && l.toUserId === u.id).at(-1)
    const first = [mine, theirs].filter(Boolean).map((l) => l!.createdAt).sort((a, b) => a.getTime() - b.getTime())[0]!
    const state = mine?.status === 'blocked' ? 'You blocked them' : mine?.status === 'active' && theirs?.status === 'active' ? 'Connected' : 'Asked to connect'
    const last = said.filter((m) => m.fromUserId === id || m.toUserId === id).at(-1)
    return [names.get(id) ?? 'Someone', numbers.get(id) ?? asked.get(id) ?? '', state, c.cell(first), c.cell(last?.createdAt), mine?.grantText ?? '', theirs?.grantText ?? '']
  }))
  const messages = csv(['When', 'Between', 'Message'], said.map((m) => {
    const other = names.get(m.fromUserId === u.id ? m.toUserId : m.fromUserId) ?? 'Someone'
    const between = m.fromUserId === u.id ? `Your Impulse to ${other}’s` : `${other}’s Impulse to yours`
    return [c.cell(m.createdAt), between, `${hideBankCodes(m.body)}${m.fileKey ? '\n(A file was sent with it.)' : ''}`]
  }))
  return [{ path: 'trusted-people.csv', content: trusted }, { path: 'messages-between-impulses.csv', content: messages }]
}

// ---- browser-use.csv and monthly-summary.csv -------------------------------------------------------------------

/** Each count of the monthly summary: its words and unit, in the order they are listed. */
const USAGE: Array<{ key: (k: string) => boolean; label: (k: string) => string; unit: string }> = [
  { key: (k) => k.startsWith('messages:'), label: (k) => `Messages on ${CHANNEL_WORDS[k.slice(9)] ?? cap(k.slice(9))}`, unit: 'Messages' },
  { key: (k) => k.startsWith('group:'), label: (k) => `Messages in group chats on ${CHANNEL_WORDS[k.slice(6)] ?? cap(k.slice(6))}`, unit: 'Messages' },
  { key: (k) => k === 'calls', label: () => 'Calls', unit: 'Calls' },
  { key: (k) => k === 'call-time', label: () => 'Time on calls', unit: 'Seconds' },
  { key: (k) => k === 'tasks', label: () => 'Things you asked Impulse to do', unit: 'Tasks' },
  { key: (k) => k === 'reminders', label: () => 'Reminders and check-ins that went off', unit: 'Times' },
  { key: (k) => k === 'browser', label: () => 'Times Impulse used your browser', unit: 'Times' },
  { key: (k) => k === 'browser-time', label: () => 'Time in your browser', unit: 'Seconds' },
  { key: (k) => k === 'peers', label: () => "Messages to other people's Impulse", unit: 'Messages' },
]

export async function activityFiles(u: User, c: Clock, monthly: Monthly, callMinutes: Map<string, number>): Promise<File[]> {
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
    s.title ?? 'A task',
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
    const html = await pageHtml(p, u.timeZone)
    if (html) files.push({ path: `${folder}/index.html`, content: html })
    if (entered.has(p.id)) files.push({ path: `${folder}/entered.json`, content: JSON.stringify(entered.get(p.id), null, 2) + '\n' })
    rows.push([
      [p.title, p.summary, p.kind === 'guide' ? 'A hotel guide' : '', p.madeFor ? `Made for ${p.madeFor}` : ''].filter(Boolean).map((s) => s!.replace(/[.\s]+$/, '')).join('. '),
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

async function pageHtml(p: PageRow, timeZone: string): Promise<string | undefined> {
  const stored = await pageStore.html(p)
  if (stored === undefined) return undefined
  try {
    return render(p, stored, { timeZone, map: null })
  } catch {
    return stored
  }
}

// ---- connected-accounts.csv and mail-and-calendar-index.csv ----------------------------------------------------

const SERVICE_WORDS: Record<Service, string> = { mail: 'Gmail', calendar: 'Calendar', tasks: 'Tasks', drive: 'Drive', docs: 'Docs', sheets: 'Sheets', slides: 'Slides', contacts: 'Contacts' }
/** Each connector by the name Settings gives it (connect/catalog.ts), so "github" reads "GitHub". */
const providerName = (id: string) => catalog().find((p) => p.id === id)?.name ?? cap(id)

export async function connectionFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const [accounts, mail, events] = await Promise.all([
    db.select({ provider: t.connectors.provider, account: t.connectors.account, scopes: t.connectors.scopes, createdAt: t.connectors.createdAt, brokenAt: t.connectors.brokenAt }).from(t.connectors).where(eq(t.connectors.userId, u.id)).orderBy(asc(t.connectors.createdAt)),
    db.select({ at: t.googleMail.at, subject: t.googleMail.subject, sender: t.googleMail.sender, account: t.googleMail.account }).from(t.googleMail).where(eq(t.googleMail.userId, u.id)),
    db.select({ starts: t.googleEvents.starts, ends: t.googleEvents.ends, allDay: t.googleEvents.allDay, title: t.googleEvents.title, location: t.googleEvents.location, status: t.googleEvents.status, account: t.googleEvents.account }).from(t.googleEvents).where(eq(t.googleEvents.userId, u.id)),
  ])
  const accountRows = csv(['Which account', 'What Impulse may use', 'Working', 'Connected on', 'Permissions Google granted'], accounts.map((a) => [
    [providerName(a.provider), a.account].filter(Boolean).join(', '), andList(servicesOf(a.provider, a.scopes ?? []).map((s) => SERVICE_WORDS[s])),
    a.brokenAt ? `No, it stopped working on ${c.cell(a.brokenAt)} and needs connecting again` : 'Yes', c.cell(a.createdAt), (a.scopes ?? []).join(' '),
  ]))
  // A mail's snippet column is left out: keepCopies (connect/mailsync.ts) never writes it, so Impulse keeps no
  // opening words to give back.
  // The copies of mail and calendar as one index, by date: what each is, is in the words, not in two lists. An
  // all-day event keeps its dates as midnight UTC, so it is written as days, the last one included.
  const day = (d: Date) => d.toISOString().slice(0, 10)
  const index = [
    ...mail.map((m) => ({ at: m.at, cells: [c.cell(m.at), '', m.subject, m.sender, 'An email', m.account] })),
    ...events.map((e) => ({
      at: e.starts,
      cells: [
        e.allDay ? day(e.starts) : c.cell(e.starts),
        e.allDay ? day(new Date(e.ends.getTime() - 86400_000)) : c.cell(e.ends),
        e.title, e.location ?? '',
        `${e.allDay ? 'An all-day event' : 'An event'}${e.status === 'tentative' ? ', not yet confirmed' : e.status === 'confirmed' ? '' : `, ${e.status}`}`,
        e.account,
      ],
    })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime())
  return [
    { path: 'connected-accounts.csv', content: accountRows },
    { path: 'mail-and-calendar-index.csv', content: csv(['When', 'Until', 'What', 'From or at', 'Kind', 'In your account'], index.map((r) => r.cells)) },
  ]
}

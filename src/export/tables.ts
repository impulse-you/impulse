// The export's tables: every list Impulse keeps about the person, one CSV each, one row per thing a person would
// count as one (a task is one row, its progress notes in one cell). Headers and fixed cells are plain words, never
// the names of tables or columns, and no internal id is written: kinds, states and sources are said in words.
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
import { csv, type Clock } from './md.ts'
import { CHANNEL_WORDS, tally, type Monthly } from './conversation.ts'
import { entryName } from './zip.ts'

type File = { path: string; content: string }
type Note = Awaited<ReturnType<typeof memory.all>>[number]

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// ---- memory.csv ------------------------------------------------------------------------------------------------

const KIND_WORDS: Record<string, string> = {
  person: 'Person', fact: 'About you', goal: 'Goal', timeline: 'Date', said_once: 'Said once', rule: 'House rule',
  preference: 'Preference', pattern: 'Habit', procedure: 'How you like things done', style: 'How you deal with Impulse',
  howto: 'How Impulse uses a website', observation: 'Noticed in your mail or calendar',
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

/** Every note Impulse remembers, newest first. The profile is about-you.md, and an old read's summary is never shown. */
export async function memoryCsv(userId: string, notes: Note[], c: Clock): Promise<string> {
  const rows = notes
    .filter((n) => n.kind !== 'profile' && n.kind !== 'summary')
    .map((n) => ({
      at: n.updatedAt,
      // A habit's subject is a key for the code, and an observation's names the account: neither is a word for them.
      cells: [KIND_WORDS[n.kind] ?? cap(n.kind.replace(/_/g, ' ')), n.kind === 'pattern' || n.kind === 'observation' ? '' : cap(n.subject?.trim() ?? ''), n.text, knownBy(n), c.cell(n.updatedAt)],
    }))
  for (const f of await memory.forgottenHabits(userId)) rows.push({ at: f.at, cells: ['Habit you asked Impulse to forget', '', f.text, 'Kept only so Impulse does not learn it again', c.cell(f.at)] })
  rows.sort((a, b) => b.at.getTime() - a.at.getTime() || String(a.cells[0]).localeCompare(String(b.cells[0])) || String(a.cells[1]).localeCompare(String(b.cells[1])) || String(a.cells[2]).localeCompare(String(b.cells[2])))
  return csv(['Kind', 'About', 'Note', 'How Impulse knows it', 'Last updated'], rows.map((r) => r.cells))
}

// ---- tasks.csv and reminders.csv ------------------------------------------------------------------------------

const TASK_STATUS: Record<string, string> = { running: 'Under way', waiting_on_user: 'Waiting for you', done: 'Done', cancelled: 'Stopped', failed: 'Could not be finished', interrupted: 'Interrupted' }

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
  const [todo, scheds] = await Promise.all([
    db.select().from(t.tasks).where(eq(t.tasks.userId, u.id)).orderBy(desc(t.tasks.createdAt), asc(t.tasks.title)),
    db.select().from(t.schedules).where(eq(t.schedules.userId, u.id)).orderBy(desc(t.schedules.createdAt), asc(t.schedules.title)),
  ])
  const clean = (s: string | null | undefined) => (s ? hideBankCodes(s) : '')
  const tasks = csv(['Task', 'What was asked', 'Progress', 'Result', 'Status', 'Waiting for', 'Started', 'Last changed'], todo.map((k) => {
    // Lines a task wrote for itself ("[paused at …]") are the app's own bookkeeping. What the person added is kept.
    const progress = (k.notes ?? '').split('\n').filter((l) => l.trim() && (!l.startsWith('[') || l.startsWith(ADDED)))
      .map((l) => (l.startsWith(ADDED) ? `You added this. ${cap(l.slice(ADDED.length).trim())}` : l))
    return [k.title, clean(k.instructions), clean(progress.join('\n')), clean(k.result), TASK_STATUS[k.status] ?? cap(k.status.replace(/_/g, ' ')), k.status === 'waiting_on_user' ? clean(k.waitingFor) : '', c.cell(k.createdAt), c.cell(k.updatedAt)]
  }))
  const reminders = csv(['Reminder', 'Kind', 'What it does', 'Goes off', 'Next', 'Last went off', 'Status', 'Made'], scheds.map((s) => {
    const p = (s.payload ?? {}) as { instructions?: unknown; on?: string }
    const when = s.kind === 'place' ? `Each time you ${p.on === 'leave' ? 'leave' : 'arrive at'} this place`
      : s.kind === 'mail' ? 'While waiting for an email'
      : s.cron ? twelveHour(describeCron(s.cron) ?? 'Repeats on a set schedule')
      : 'Once'
    const status = s.active ? 'Running' : !s.cron && s.lastRunAt ? 'Finished' : 'Stopped'
    return [s.title, SCHEDULE_KINDS[s.kind] ?? 'Scheduled', typeof p.instructions === 'string' ? clean(p.instructions) : '', when, s.active ? c.cell(s.nextRunAt) : '', c.cell(s.lastRunAt), status, c.cell(s.createdAt)]
  }))
  return [{ path: 'tasks.csv', content: tasks }, { path: 'reminders.csv', content: reminders }]
}

// ---- orders.csv ------------------------------------------------------------------------------------------------

const ORDER_STATUS: Record<string, string> = { placed: 'Placed', delivered: 'Delivered', cancelled: 'Cancelled', returned: 'Returned', refund_promised: 'Refund promised', refunded: 'Refunded' }

export async function ordersCsv(u: User, c: Clock): Promise<string> {
  const bought = await orm().select().from(t.orders).where(eq(t.orders.userId, u.id)).orderBy(desc(t.orders.orderedAt))
  return csv(['Ordered', 'Item', 'Size or kind', 'Quantity', 'Seller', 'Total', 'Order number', 'Status', 'Return by', 'Cancel by', 'Refund', 'Refund by', 'How Impulse knows it'],
    bought.map((o) => [c.cell(o.orderedAt), o.item, o.variant, o.quantity, o.seller, o.total, o.reference, ORDER_STATUS[o.status] ?? cap(o.status.replace(/_/g, ' ')), o.returnBy, o.cancelBy, o.refund, o.refundBy, o.source === 'task' ? 'Impulse placed it for you' : 'Read in your order emails']))
}

// ---- trusted-people.csv and trusted-people-messages.csv --------------------------------------------------------

export async function peopleFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const links = await db.select().from(t.connections).where(or(eq(t.connections.fromUserId, u.id), eq(t.connections.toUserId, u.id))).orderBy(asc(t.connections.createdAt))
  const said = await db.select().from(t.agentMessages).where(or(eq(t.agentMessages.fromUserId, u.id), eq(t.agentMessages.toUserId, u.id))).orderBy(asc(t.agentMessages.createdAt))
  const others = [...new Set([...links.flatMap((l) => [l.fromUserId, l.toUserId]), ...said.flatMap((m) => [m.fromUserId, m.toUserId])])].filter((id): id is string => !!id && id !== u.id)
  // Only their name: their number and the rest of their account are theirs.
  const names = new Map((others.length ? await db.select({ id: t.users.id, name: t.users.name, status: t.users.status }).from(t.users).where(inArray(t.users.id, others)) : []).map((r) => [r.id, r.status === 'deleted' ? 'Deleted account' : (r.name ?? 'Someone without a name yet')]))
  const people = [...new Set(links.map((l) => (l.fromUserId === u.id ? l.toUserId : l.fromUserId)).filter((x): x is string => !!x))]
  const trusted = csv(['Name', 'Status', 'Since', 'Last message', 'What your Impulse may share', 'What theirs may share'], people.map((id) => {
    const mine = links.filter((l) => l.fromUserId === u.id && l.toUserId === id).at(-1)
    const theirs = links.filter((l) => l.fromUserId === id && l.toUserId === u.id).at(-1)
    const first = [mine, theirs].filter(Boolean).map((l) => l!.createdAt).sort((a, b) => a.getTime() - b.getTime())[0]!
    const state = mine?.status === 'blocked' ? 'Blocked' : mine?.status === 'active' && theirs?.status === 'active' ? 'Connected' : 'Asked to connect'
    const last = said.filter((m) => m.fromUserId === id || m.toUserId === id).at(-1)
    return [names.get(id) ?? 'Someone', state, c.cell(first), c.cell(last?.createdAt), mine?.grantText ?? '', theirs?.grantText ?? '']
  }))
  const messages = csv(['When', 'With', 'From', 'Message', 'File sent with it'], said.map((m) => {
    const other = names.get(m.fromUserId === u.id ? m.toUserId : m.fromUserId) ?? 'Someone'
    return [c.cell(m.createdAt), other, m.fromUserId === u.id ? 'Your Impulse' : `${other}’s Impulse`, hideBankCodes(m.body), m.fileKey ? 'Yes' : '']
  }))
  return [{ path: 'trusted-people.csv', content: trusted }, { path: 'trusted-people-messages.csv', content: messages }]
}

// ---- browser-sessions.csv and usage.csv -----------------------------------------------------------------------

/** Each count of the monthly summary: its words and unit, in the order they are listed. */
const USAGE: Array<{ key: (k: string) => boolean; label: (k: string) => string; unit: string }> = [
  { key: (k) => k.startsWith('messages:'), label: (k) => `Messages on ${CHANNEL_WORDS[k.slice(9)] ?? cap(k.slice(9))}`, unit: 'Messages' },
  { key: (k) => k.startsWith('group:'), label: (k) => `Messages in group chats on ${CHANNEL_WORDS[k.slice(6)] ?? cap(k.slice(6))}`, unit: 'Messages' },
  { key: (k) => k === 'calls', label: () => 'Calls', unit: 'Calls' },
  { key: (k) => k === 'call-time', label: () => 'Time on calls', unit: 'Seconds' },
  { key: (k) => k === 'tasks', label: () => 'Tasks started', unit: 'Tasks' },
  { key: (k) => k === 'reminders', label: () => 'Reminders and check-ins that went off', unit: 'Times' },
  { key: (k) => k === 'browser', label: () => 'Browser sessions', unit: 'Sessions' },
  { key: (k) => k === 'browser-time', label: () => 'Time in the browser', unit: 'Seconds' },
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
  const sessions = csv(['Started', 'Ended', 'For the task'], browsing.map((s) => [c.cell(s.startedAt), c.cell(s.endedAt), s.title ?? '']))
  const rows: unknown[][] = []
  for (const month of [...monthly.keys()].sort()) {
    const byWhat = monthly.get(month)!
    for (const use of USAGE) for (const what of [...byWhat.keys()].filter(use.key).sort()) {
      const e = byWhat.get(what)!
      rows.push([month, use.label(what), e.n, use.unit, e.days.size])
    }
  }
  const usage = csv(['Month', 'What', 'Amount', 'Counted in', 'Days active'], rows)
  return [{ path: 'browser-sessions.csv', content: sessions }, { path: 'usage.csv', content: usage }]
}

// ---- pages/ and pages.csv --------------------------------------------------------------------------------------

/** Each page as pages/<title>/index.html (and what people entered on it beside it), and pages.csv listing them. */
export async function pageFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const made = await db.select().from(t.pages).where(eq(t.pages.userId, u.id)).orderBy(asc(t.pages.createdAt))
  const entered = new Map(made.length ? (await db.select({ id: t.pageData.pageId, data: t.pageData.data }).from(t.pageData).where(inArray(t.pageData.pageId, made.map((p) => p.id)))).map((r) => [r.id, r.data]) : [])
  const taken = new Set<string>()
  const files: File[] = []
  const rows: unknown[][] = []
  for (const p of made) {
    const folder = entryName(p.title, taken)
    const html = await pageHtml(p, u.timeZone)
    if (html) files.push({ path: `pages/${folder}/index.html`, content: html })
    if (entered.has(p.id)) files.push({ path: `pages/${folder}/entered.json`, content: JSON.stringify(entered.get(p.id), null, 2) + '\n' })
    rows.push([p.title, p.summary ?? '', html ? `pages/${folder}/index.html` : '', p.isPublic ? 'Anyone with the link' : 'Only you', pageLink(p), c.cell(p.createdAt), c.cell(p.updatedAt), entered.has(p.id) ? `pages/${folder}/entered.json` : ''])
  }
  files.push({ path: 'pages.csv', content: csv(['Title', 'About', 'File', 'Who can open it', 'Link', 'Created', 'Updated', 'What people entered'], rows) })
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

// ---- accounts.csv, mail-index.csv and calendar-index.csv -------------------------------------------------------

const SERVICE_WORDS: Record<Service, string> = { mail: 'Gmail', calendar: 'Calendar', tasks: 'Tasks', drive: 'Drive', docs: 'Docs', sheets: 'Sheets', slides: 'Slides', contacts: 'Contacts' }
/** Each connector by the name Settings gives it (connect/catalog.ts), so "github" reads "GitHub". */
const providerName = (id: string) => catalog().find((p) => p.id === id)?.name ?? cap(id)
const and_ = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '')

export async function connectionFiles(u: User, c: Clock): Promise<File[]> {
  const db = orm()
  const [accounts, mail, events] = await Promise.all([
    db.select({ provider: t.connectors.provider, account: t.connectors.account, scopes: t.connectors.scopes, createdAt: t.connectors.createdAt, brokenAt: t.connectors.brokenAt }).from(t.connectors).where(eq(t.connectors.userId, u.id)).orderBy(asc(t.connectors.createdAt)),
    db.select({ at: t.googleMail.at, subject: t.googleMail.subject, account: t.googleMail.account }).from(t.googleMail).where(eq(t.googleMail.userId, u.id)).orderBy(asc(t.googleMail.at)),
    db.select({ starts: t.googleEvents.starts, ends: t.googleEvents.ends, allDay: t.googleEvents.allDay, title: t.googleEvents.title, status: t.googleEvents.status }).from(t.googleEvents).where(eq(t.googleEvents.userId, u.id)).orderBy(asc(t.googleEvents.starts)),
  ])
  const accountRows = csv(['Service', 'Account', 'What Impulse may use', 'Working', 'Connected', 'Permissions Google granted'], accounts.map((a) => [
    providerName(a.provider), a.account, and_(servicesOf(a.provider, a.scopes ?? []).map((s) => SERVICE_WORDS[s])),
    a.brokenAt ? `No, it stopped working on ${c.cell(a.brokenAt)} and needs connecting again` : 'Yes', c.cell(a.createdAt), (a.scopes ?? []).join(' '),
  ]))
  // An all-day event keeps its dates as midnight UTC, so it is written as days, not times.
  const day = (d: Date) => d.toISOString().slice(0, 10)
  return [
    { path: 'accounts.csv', content: accountRows },
    { path: 'mail-index.csv', content: csv(['Date', 'Subject', 'Account'], mail.map((m) => [c.cell(m.at), m.subject, m.account])) },
    { path: 'calendar-index.csv', content: csv(['Starts', 'Ends', 'All day', 'Title', 'Status'], events.map((e) => [e.allDay ? day(e.starts) : c.cell(e.starts), e.allDay ? day(e.ends) : c.cell(e.ends), e.allDay ? 'Yes' : 'No', e.title, cap(e.status)])) },
  ]
}

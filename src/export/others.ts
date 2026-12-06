// The smaller files of the export, each its own function: peers.md (trusted people and what the two assistants
// wrote), activity.md (browser sessions and a monthly usage summary worked out now from the person's own rows),
// files/ (each page Impulse made, and what was entered on it), connections/ (the accounts they connected and an
// index of the mail and calendar copies kept) and orders.md (what they bought and booked).
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { pages as pageStore, render, type PageRow } from '../pages/pages.ts'
import { pageLink } from '../web/hosts.ts'
import { servicesOf, type Service } from '../connect/oauth.ts'
import { catalog } from '../connect/catalog.ts'
import { hideBankCodes } from '../connect/codes.ts'
import { block, count, csv, fileLink, inline, type Clock } from './md.ts'
import { CHANNEL_WORDS, tally, type Monthly } from './conversation.ts'
import { entryName } from './zip.ts'

// ---- peers.md -------------------------------------------------------------------------------------------------

export async function peersMd(u: User, c: Clock): Promise<string> {
  const db = orm()
  const links = await db.select().from(t.connections).where(or(eq(t.connections.fromUserId, u.id), eq(t.connections.toUserId, u.id))).orderBy(asc(t.connections.createdAt))
  const said = await db.select().from(t.agentMessages).where(or(eq(t.agentMessages.fromUserId, u.id), eq(t.agentMessages.toUserId, u.id))).orderBy(asc(t.agentMessages.createdAt))
  const others = [...new Set([...links.flatMap((l) => [l.fromUserId, l.toUserId]), ...said.flatMap((m) => [m.fromUserId, m.toUserId])])].filter((id): id is string => !!id && id !== u.id)
  // Only their name: their number and the rest of their account are theirs.
  const names = new Map((others.length ? await db.select({ id: t.users.id, name: t.users.name, status: t.users.status }).from(t.users).where(inArray(t.users.id, others)) : []).map((r) => [r.id, r.status === 'deleted' ? 'Deleted account' : (r.name ?? 'Someone without a name yet')]))
  const out = ['# Impulse to Impulse', '', 'The people whose Impulse yours is connected with, by name, and what the two wrote to each other for you.', '', '## Connections', '']
  const people = [...new Set(links.map((l) => (l.fromUserId === u.id ? l.toUserId : l.fromUserId)).filter((x): x is string => !!x))]
  if (!people.length) out.push('You are not connected with anyone yet.', '')
  for (const id of people) {
    const mine = links.filter((l) => l.fromUserId === u.id && l.toUserId === id).at(-1)
    const theirs = links.filter((l) => l.fromUserId === id && l.toUserId === u.id).at(-1)
    const first = [mine, theirs].filter(Boolean).map((l) => l!.createdAt).sort((a, b) => a.getTime() - b.getTime())[0]!
    const state = mine?.status === 'blocked' ? 'blocked' : mine?.status === 'active' && theirs?.status === 'active' ? 'connected' : 'asked, not yet connected'
    const last = said.filter((m) => m.fromUserId === id || m.toUserId === id).at(-1)
    out.push(`- **${inline(names.get(id) ?? 'Someone')}** · ${state} · since ${c.at(first)}${last ? ` · last message ${c.at(last.createdAt)}` : ''}`)
    out.push(`  - What your Impulse may share with them · ${mine?.grantText ? inline(mine.grantText) : 'nothing set'}`)
    out.push(`  - What theirs may share with yours · ${theirs?.grantText ? inline(theirs.grantText) : 'nothing set'}`)
  }
  out.push('')
  for (const id of new Set(said.map((m) => (m.fromUserId === u.id ? m.toUserId : m.fromUserId)))) {
    const name = names.get(id) ?? 'Someone'
    out.push(`## Messages with ${inline(name)}`, '')
    for (const m of said.filter((x) => x.fromUserId === id || x.toUserId === id)) {
      out.push('---', `**${c.stamp(m.createdAt)}** · **${m.fromUserId === u.id ? 'Your Impulse' : `${inline(name)}’s Impulse`}**`, '', block(hideBankCodes(m.body)), ...(m.fileKey ? ['', '*A file was sent with it.*'] : []), '')
    }
  }
  return out.join('\n')
}

// ---- activity.md -----------------------------------------------------------------------------------------------

const USAGE_WORDS: Array<[RegExp, (m: RegExpMatchArray) => string, string]> = [
  [/^messages:(.+)$/, (m) => `Messages on ${CHANNEL_WORDS[m[1]!] ?? m[1]}`, 'message'],
  [/^group:(.+)$/, (m) => `Your messages and Impulse's in group chats on ${CHANNEL_WORDS[m[1]!] ?? m[1]}`, 'message'],
  [/^calls$/, () => 'Calls', 'call'],
  [/^tasks$/, () => 'Tasks started', 'task'],
  [/^browser$/, () => 'Browser sessions', 'session'],
  [/^reminders$/, () => 'Reminders and check-ins that went off', 'time'],
]

export async function activityMd(u: User, c: Clock, monthly: Monthly, callMinutes: Map<string, number>): Promise<string> {
  const db = orm()
  const [browsing, started, fired] = await Promise.all([
    db.select().from(t.browserSessions).where(eq(t.browserSessions.userId, u.id)).orderBy(asc(t.browserSessions.startedAt)),
    db.select({ at: t.tasks.createdAt }).from(t.tasks).where(eq(t.tasks.userId, u.id)),
    db.select({ at: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'timer'))),
  ])
  const browserMinutes = new Map<string, number>()
  for (const s of browsing) {
    const month = c.month(s.startedAt)
    tally(monthly, month, 'browser', c.ymd(s.startedAt))
    if (s.endedAt) browserMinutes.set(month, (browserMinutes.get(month) ?? 0) + Math.max(0, s.endedAt.getTime() - s.startedAt.getTime()) / 60_000)
  }
  for (const k of started) tally(monthly, c.month(k.at), 'tasks', c.ymd(k.at))
  for (const e of fired) tally(monthly, c.month(e.at), 'reminders', c.ymd(e.at))

  const out = ['# Browser sessions', '', 'Each time Impulse used your own browser for a task.', '']
  if (!browsing.length) out.push('None yet.')
  for (const s of [...browsing].reverse()) out.push(`- **${c.at(s.startedAt)}**${s.endedAt ? ` (ended ${c.at(s.endedAt)})` : ' (still open, or the copy running it stopped)'} · ${s.title ? inline(s.title) : 'a task'}`)
  out.push('', '# Monthly usage summary', '', 'Worked out when this export was made, from your own messages, tasks, calls, browser sessions and reminders.', '')
  const days = (n: number) => `${count(n, 'day')} active`
  for (const month of [...monthly.keys()].sort()) {
    out.push(`## ${month}`, '')
    const byWhat = monthly.get(month)!
    for (const what of [...byWhat.keys()].sort()) {
      const e = byWhat.get(what)!
      const w = USAGE_WORDS.find(([re]) => re.test(what))
      if (!w) continue
      out.push(`- **${inline(w[1](what.match(w[0])!))}** · ${count(e.n, w[2])} (${days(e.days.size)})`)
      if (what === 'calls' && callMinutes.get(month)) out.push(`- **Call time** · ${count(Math.round(callMinutes.get(month)!), 'minute')} (${days(e.days.size)})`)
      if (what === 'browser' && browserMinutes.get(month)) out.push(`- **Browser time** · ${count(Math.round(browserMinutes.get(month)!), 'minute')} (${days(e.days.size)})`)
    }
    out.push('')
  }
  if (!monthly.size) out.push('Nothing yet.', '')
  return out.join('\n')
}

// ---- files/ ----------------------------------------------------------------------------------------------------

/** Each page as files/<title>/index.html (and entered.json beside it), and files/index.md listing them. */
export async function pageFiles(u: User, c: Clock): Promise<Array<{ path: string; content: string }>> {
  const db = orm()
  const made = await db.select().from(t.pages).where(eq(t.pages.userId, u.id)).orderBy(asc(t.pages.createdAt))
  const entered = new Map(made.length ? (await db.select({ id: t.pageData.pageId, data: t.pageData.data }).from(t.pageData).where(inArray(t.pageData.pageId, made.map((p) => p.id)))).map((r) => [r.id, r.data]) : [])
  const taken = new Set<string>()
  const files: Array<{ path: string; content: string }> = []
  const index = ['# Your pages', '', 'Every page Impulse made for you, in a folder named after its title. Open index.html in a browser. What people entered on a page is in entered.json beside it.', '']
  if (!made.length) index.push('Impulse has not made you a page yet.')
  for (const p of made) {
    const folder = entryName(p.title, taken)
    const html = await pageHtml(p, u.timeZone)
    if (html) files.push({ path: `files/${folder}/index.html`, content: html })
    if (entered.has(p.id)) files.push({ path: `files/${folder}/entered.json`, content: JSON.stringify(entered.get(p.id), null, 2) + '\n' })
    const title = html ? fileLink(p.title, `${folder}/index.html`) : `${inline(p.title)} *(its page is no longer kept)*`
    index.push(`- **${title}** · ${p.isPublic ? 'public, anyone with the link can open it' : 'private'} · created ${c.at(p.createdAt)} · updated ${c.at(p.updatedAt)} · ${inline(pageLink(p))}`)
    if (p.summary) index.push(`  - ${inline(p.summary)}`)
  }
  files.push({ path: 'files/index.md', content: index.join('\n') + '\n' })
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

// ---- connections/ ----------------------------------------------------------------------------------------------

const SERVICE_WORDS: Record<Service, string> = { mail: 'Gmail', calendar: 'Calendar', tasks: 'Tasks', drive: 'Drive', docs: 'Docs', sheets: 'Sheets', slides: 'Slides', contacts: 'Contacts' }
/** Each connector by the name Settings gives it (connect/catalog.ts), so "github" reads "GitHub". */
const providerName = (id: string) => catalog().find((p) => p.id === id)?.name ?? id

export async function connectionFiles(u: User, c: Clock): Promise<Array<{ path: string; content: string }>> {
  const db = orm()
  const [accounts, mail, events] = await Promise.all([
    db.select({ provider: t.connectors.provider, account: t.connectors.account, scopes: t.connectors.scopes, createdAt: t.connectors.createdAt, indexedAt: t.connectors.indexedAt, brokenAt: t.connectors.brokenAt }).from(t.connectors).where(eq(t.connectors.userId, u.id)).orderBy(asc(t.connectors.createdAt)),
    db.select({ at: t.googleMail.at, subject: t.googleMail.subject, account: t.googleMail.account }).from(t.googleMail).where(eq(t.googleMail.userId, u.id)).orderBy(desc(t.googleMail.at)),
    db.select({ starts: t.googleEvents.starts, ends: t.googleEvents.ends, allDay: t.googleEvents.allDay, title: t.googleEvents.title, status: t.googleEvents.status }).from(t.googleEvents).where(eq(t.googleEvents.userId, u.id)).orderBy(asc(t.googleEvents.starts)),
  ])
  const list = ['# Connected accounts', '', 'The accounts you connected, what each lets Impulse use, and an index of the copies of your mail and calendar Impulse keeps (dates, subjects and titles only).', '']
  if (!accounts.length) list.push('You have not connected an account.')
  for (const a of accounts) {
    const can = servicesOf(a.provider, a.scopes ?? []).map((s) => SERVICE_WORDS[s])
    list.push(`- **${inline(providerName(a.provider))}** · ${a.account ? inline(a.account) : 'one account'} · ${a.brokenAt ? `stopped working ${c.at(a.brokenAt)}, connect it again to carry on` : 'working'} · connected ${c.at(a.createdAt)}${a.indexedAt ? ` · last read ${c.at(a.indexedAt)}` : ''}`)
    if (can.length) list.push(`  - Impulse may use ${can.length > 1 ? `${can.slice(0, -1).join(', ')} and ${can.at(-1)}` : can[0]}.`)
  }
  list.push('', `- ${fileLink('gmail-index.csv', 'gmail-index.csv')} · ${count(mail.length, 'mail')} from the last 90 days`, `- ${fileLink('calendar-index.csv', 'calendar-index.csv')} · ${count(events.length, 'event')}`)
  return [
    { path: 'connections/accounts.md', content: list.join('\n') + '\n' },
    { path: 'connections/gmail-index.csv', content: csv(['date', 'subject', 'account'], mail.map((m) => [m.at, m.subject, m.account])) },
    { path: 'connections/calendar-index.csv', content: csv(['start', 'end', 'all_day', 'title', 'status'], events.map((e) => [e.starts, e.ends, e.allDay ? 'yes' : 'no', e.title, e.status])) },
  ]
}

// ---- orders.md -------------------------------------------------------------------------------------------------

const ORDER_STATUS: Record<string, string> = { placed: 'Placed', delivered: 'Delivered', cancelled: 'Cancelled', returned: 'Returned', refund_promised: 'Refund promised', refunded: 'Refunded' }

export async function ordersMd(u: User, c: Clock): Promise<string> {
  const bought = await orm().select().from(t.orders).where(eq(t.orders.userId, u.id)).orderBy(desc(t.orders.orderedAt))
  const out = ['# Orders and bookings', '', 'What Impulse placed for you, and what it read in your order emails. Impulse reads "the usual" from here.', '']
  if (!bought.length) out.push('None yet.')
  for (const o of bought) {
    const head = [o.quantity && o.quantity > 1 ? `${o.quantity} ×` : '', inline(o.item), o.variant ? `(${inline(o.variant)})` : ''].filter(Boolean).join(' ')
    out.push(`## ${head}`, '')
    const parts = [
      `${ORDER_STATUS[o.status] ?? inline(o.status)}`,
      `ordered ${c.at(o.orderedAt)}`,
      o.seller ? `from ${inline(o.seller)}` : '',
      o.total ? `total ${inline(o.total)}` : '',
      o.reference ? `order number ${inline(o.reference)}` : '',
      o.source === 'task' ? 'placed by Impulse' : 'from your email',
    ].filter(Boolean)
    out.push(`*${parts.join(' · ')}*`, '')
    if (o.returnBy) out.push(`- Can be returned until ${inline(o.returnBy)}`)
    if (o.cancelBy) out.push(`- Can be cancelled until ${inline(o.cancelBy)}`)
    if (o.refund) out.push(`- Refund of ${inline(o.refund)}${o.refundBy ? ` promised by ${inline(o.refundBy)}` : ''}`)
    out.push('')
  }
  return out.join('\n')
}

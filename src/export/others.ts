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
  // As Instinct's peers.md: the connections, then the messages with each person.
  const out = ['# Impulse to Impulse', '', '## Connections', '']
  const people = [...new Set(links.map((l) => (l.fromUserId === u.id ? l.toUserId : l.fromUserId)).filter((x): x is string => !!x))]
  if (!people.length) out.push('You are not connected with anyone yet.')
  for (const id of people) {
    const mine = links.filter((l) => l.fromUserId === u.id && l.toUserId === id).at(-1)
    const theirs = links.filter((l) => l.fromUserId === id && l.toUserId === u.id).at(-1)
    const first = [mine, theirs].filter(Boolean).map((l) => l!.createdAt).sort((a, b) => a.getTime() - b.getTime())[0]!
    const state = mine?.status === 'blocked' ? 'blocked' : mine?.status === 'active' && theirs?.status === 'active' ? 'connected' : 'requested'
    const last = said.filter((m) => m.fromUserId === id || m.toUserId === id).at(-1)
    out.push(`- **${inline(names.get(id) ?? 'Someone')}** · ${state} ${c.at(first)}${last ? ` · last message ${c.at(last.createdAt)}` : ''}`)
    out.push(`  - What your Impulse may share · ${mine?.grantText ? inline(mine.grantText) : 'nothing set yet'}`)
    out.push(`  - What theirs may share · ${theirs?.grantText ? inline(theirs.grantText) : 'nothing set yet'}`)
  }
  for (const id of new Set(said.map((m) => (m.fromUserId === u.id ? m.toUserId : m.fromUserId)))) {
    const name = names.get(id) ?? 'Someone'
    out.push('', `## Messages with ${inline(name)}`, '')
    for (const m of said.filter((x) => x.fromUserId === id || x.toUserId === id)) {
      out.push('---', `**${c.stamp(m.createdAt)}** · **${m.fromUserId === u.id ? 'Your Impulse' : `${inline(name)}’s Impulse`}**`, '', block(hideBankCodes(m.body)), ...(m.fileKey ? ['', '*A file was sent with it.*'] : []), '')
    }
  }
  return out.join('\n').replace(/\n+$/, '\n')
}

// ---- activity.md -----------------------------------------------------------------------------------------------

/** Each count of the monthly summary: its label and unit, in the order they are listed. */
const USAGE: Array<{ key: (k: string) => boolean; label: (k: string) => string; unit: string; many?: string }> = [
  { key: (k) => k === 'peers', label: () => "Messages to other people's Impulse", unit: 'message' },
  { key: (k) => k === 'browser', label: () => 'Cloud browser sessions', unit: 'session' },
  { key: (k) => k === 'browser-time', label: () => 'Cloud browser time', unit: 'second' },
  { key: (k) => k === 'calls', label: () => 'Calls', unit: 'call' },
  { key: (k) => k === 'call-time', label: () => 'Call time', unit: 'second' },
  { key: (k) => k === 'messages:imessage' || k === 'messages:sms', label: () => 'Text messages', unit: 'message' },
  { key: (k) => k === 'messages:app', label: () => 'Messages in the Impulse app', unit: 'message' },
  { key: (k) => k === 'messages:telegram', label: () => 'Messages on Telegram', unit: 'message' },
  { key: (k) => k === 'messages:email', label: () => 'Emails', unit: 'email' },
  { key: (k) => k.startsWith('group:'), label: (k) => `Messages in group chats on ${CHANNEL_WORDS[k.slice(6)] ?? k.slice(6)}`, unit: 'message' },
  { key: (k) => k === 'tasks', label: () => 'Background tasks started', unit: 'task' },
  { key: (k) => k === 'reminders', label: () => 'Reminders and check-ins fired', unit: 'time' },
  { key: (k) => k === 'messages:whatsapp', label: () => 'Messages on WhatsApp', unit: 'message' },
]

export async function activityMd(u: User, c: Clock, monthly: Monthly, callMinutes: Map<string, number>): Promise<string> {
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
  // Call time is counted in seconds, on the days the calls were (conversation.ts counts them as minutes by month).
  for (const [month, mins] of callMinutes) {
    const calls = monthly.get(month)?.get('calls')
    if (calls) monthly.get(month)!.set('call-time', { n: Math.round(mins * 60), days: calls.days })
  }

  // As Instinct's activity.md: each browser session oldest first, then a summary of each month.
  const out = ['# Browser sessions', '']
  if (!browsing.length) out.push('None yet.')
  for (const s of browsing) out.push(`- **${c.at(s.startedAt)}** (${s.endedAt ? `ended ${c.at(s.endedAt)}` : 'still open, or the copy running it stopped'}) · ${s.title ? inline(s.title) : 'a task'}`)
  out.push('', '# Monthly usage summary', '')
  for (const month of [...monthly.keys()].sort()) {
    out.push(`## ${month}`, '')
    const byWhat = monthly.get(month)!
    for (const u of USAGE) {
      for (const what of [...byWhat.keys()].filter(u.key).sort()) {
        const e = byWhat.get(what)!
        out.push(`- **${inline(u.label(what))}** ${count(e.n, u.unit)} (${count(e.days.size, 'day')} active)`)
      }
    }
    out.push('')
  }
  if (!monthly.size) out.push('Nothing yet.', '')
  // Instinct's ends with a blank line after the last month.
  return out.join('\n') + '\n'
}

// ---- files/ ----------------------------------------------------------------------------------------------------

/** Each page as files/<title>/index.html (and entered.json beside it), and files/index.md listing them. */
export async function pageFiles(u: User, c: Clock): Promise<Array<{ path: string; content: string }>> {
  const db = orm()
  const made = await db.select().from(t.pages).where(eq(t.pages.userId, u.id)).orderBy(asc(t.pages.createdAt))
  const entered = new Map(made.length ? (await db.select({ id: t.pageData.pageId, data: t.pageData.data }).from(t.pageData).where(inArray(t.pageData.pageId, made.map((p) => p.id)))).map((r) => [r.id, r.data]) : [])
  const taken = new Set<string>()
  const files: Array<{ path: string; content: string }> = []
  // As Instinct's files/index.md: each page linked by its title, then its state and dates. Its address and the
  // sentence about it follow, which Impulse keeps for each page.
  const index = ['# Your Files', '']
  if (!made.length) index.push('Impulse has not made you a page yet.')
  for (const p of made) {
    const folder = entryName(p.title, taken)
    const html = await pageHtml(p, u.timeZone)
    if (html) files.push({ path: `files/${folder}/index.html`, content: html })
    if (entered.has(p.id)) files.push({ path: `files/${folder}/entered.json`, content: JSON.stringify(entered.get(p.id), null, 2) + '\n' })
    const title = html ? fileLink(p.title, `${folder}/index.html`) : `${inline(p.title)} *(its page is no longer kept)*`
    index.push(`- **${title}** · ${p.isPublic ? 'public' : 'private'} · published · created ${c.at(p.createdAt)} · updated ${c.at(p.updatedAt)} · ${inline(pageLink(p))}`)
    if (p.summary) index.push(`  - ${inline(p.summary)}`)
  }
  files.push({ path: 'files/index.md', content: index.join('\n') + '\n\n' })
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

/** The parts of a Google account, by Instinct's names for them, with the permissions that are theirs. */
const GOOGLE_PARTS: Array<{ name: string; has: Service[]; scope: RegExp }> = [
  { name: 'Gmail', has: ['mail'], scope: /(^|\/)(gmail\.|mail\.google\.com)/ },
  { name: 'Google Calendar', has: ['calendar'], scope: /\/auth\/calendar/ },
  { name: 'Google Drive and Docs', has: ['drive', 'docs'], scope: /\/auth\/(drive|documents)/ },
  { name: 'Google Sheets', has: ['sheets'], scope: /\/auth\/spreadsheets/ },
  { name: 'Google Slides', has: ['slides'], scope: /\/auth\/presentations/ },
  { name: 'Google Tasks', has: ['tasks'], scope: /\/auth\/tasks/ },
  { name: 'Google Contacts', has: ['contacts'], scope: /\/auth\/contacts/ },
]
/** Each connector by the name Settings gives it (connect/catalog.ts), so "github" reads "GitHub". */
const providerName = (id: string) => catalog().find((p) => p.id === id)?.name ?? id

export async function connectionFiles(u: User, c: Clock): Promise<Array<{ path: string; content: string }>> {
  const db = orm()
  const [accounts, mail, events] = await Promise.all([
    db.select({ provider: t.connectors.provider, account: t.connectors.account, scopes: t.connectors.scopes, createdAt: t.connectors.createdAt, brokenAt: t.connectors.brokenAt }).from(t.connectors).where(eq(t.connectors.userId, u.id)).orderBy(asc(t.connectors.createdAt)),
    db.select({ at: t.googleMail.at, subject: t.googleMail.subject, account: t.googleMail.account }).from(t.googleMail).where(eq(t.googleMail.userId, u.id)).orderBy(asc(t.googleMail.at)),
    db.select({ starts: t.googleEvents.starts, ends: t.googleEvents.ends, allDay: t.googleEvents.allDay, title: t.googleEvents.title, status: t.googleEvents.status }).from(t.googleEvents).where(eq(t.googleEvents.userId, u.id)).orderBy(asc(t.googleEvents.starts)),
  ])
  // As Instinct's connections/accounts.md: a line for each part of an account Impulse may use ("Gmail", "Google
  // Calendar"), its address, whether it works and when it was connected, and the permissions under it.
  const list = ['# Connected accounts', '']
  if (!accounts.length) list.push('You have not connected an account.')
  for (const a of accounts) {
    const state = a.brokenAt ? 'needs reconnecting' : 'connected'
    const parts = a.provider === 'google' ? GOOGLE_PARTS.filter((g) => g.has.some((s) => servicesOf(a.provider, a.scopes ?? []).includes(s))) : [{ name: providerName(a.provider), has: [] as Service[], scope: /./ }]
    for (const [i, part] of parts.entries()) {
      list.push(`- **${inline(part.name)}** · ${a.account ? inline(a.account) : 'one account'} · ${state} · connected ${c.at(a.createdAt)}`)
      // What Google granted, as it named it: the scopes of this part, and the account's own sign-in ones under the first.
      const scopes = (a.scopes ?? []).filter((s) => part.scope.test(s) || (i === 0 && !GOOGLE_PARTS.some((g) => g.scope.test(s))))
      if (scopes.length) list.push(`  - Permissions · ${scopes.map(inline).join(', ')}`)
    }
  }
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

// What Impulse keeps about the person, shown to them and theirs to remove: every reminder and routine it
// has scheduled, and what it remembers about them and the house rules it follows, and all of it as one file to
// download. Each route answers for the signed-in person's own things only; another person's id is answered as
// not found, the same as one that never existed.
import { route, json, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { asc, eq, inArray } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { memory, schedules, type User } from '../db/repo.ts'
import { SCHEDULE_KINDS, listSchedules, scheduleView } from '../schedule/list.ts'
import { describeCron } from '../schedule/cron.ts'
import { connectedAccounts } from '../connect/oauth.ts'
import { pageLink } from './hosts.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

route('GET', '/api/schedules', async (_req, res, ctx) => {
  json(res, 200, { schedules: await listSchedules(me(ctx)) })
})

// Stopped the same way as when they ask in chat (cancel_schedule): it never goes off again.
route('DELETE', '/api/schedules/:id', async (_req, res, ctx) => {
  if (!(await schedules.cancel(me(ctx).id, ctx.params.id!))) return json(res, 404, { error: 'That reminder isn’t here any more.' })
  json(res, 200, { ok: true })
})

/**
 * Notes Impulse keeps for itself are not listed: what it noticed in connected accounts (observations, cleared
 * with "Delete imported data") and how to get around a website (howto). Every other kind is, including any kind
 * added later, so nothing it remembers about them is hidden by being new.
 */
export const UNLISTED_NOTES = new Set(['observation', 'howto'])

export async function listNotes(userId: string) {
  const all = await memory.all(userId)
  return { notes: all.filter((n) => !UNLISTED_NOTES.has(n.kind)), observed: all.filter((n) => n.kind === 'observation').length }
}

route('GET', '/api/memories', async (_req, res, ctx) => {
  json(res, 200, await listNotes(me(ctx).id))
})

// Forgotten the same way as when they ask in chat (update_memory with forget).
route('DELETE', '/api/memories/:id', async (_req, res, ctx) => {
  if (!(await memory.forget(me(ctx).id, ctx.params.id!))) return json(res, 404, { error: 'That note isn’t here any more.' })
  json(res, 200, { ok: true })
})

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Where a note came from, in words: "you or Impulse in chat", or the connected account it was read from. */
export function fromWords(source: string | null): string {
  if (!source) return 'you or Impulse in chat'
  const [service, , ...account] = source.split(':')
  return `read from your ${service === 'google' ? 'Google' : service} account${account.length ? ` ${account.join(':')}` : ''}`
}

/**
 * Everything Impulse keeps for the person, as one file they can take away: their account, what it remembers,
 * the house rules, every schedule (stopped ones too, marked so), the pages it made, the connected accounts, what
 * they bought and booked, and the habits they asked it to forget.
 * Vault items are listed by name and kind only. Their contents, and even the hint shown beside one in the
 * Vault (a username, the last four digits of a card, a city), are values, so they are never read here.
 */
export async function exportFor(u: User, now = new Date()) {
  const notes = await memory.all(u.id)
  const scheds = await orm().select().from(t.schedules).where(eq(t.schedules.userId, u.id)).orderBy(asc(t.schedules.createdAt))
  const made = await orm().select().from(t.pages).where(eq(t.pages.userId, u.id)).orderBy(asc(t.pages.createdAt))
  const entered = new Map(made.length ? (await orm().select({ id: t.pageData.pageId, data: t.pageData.data }).from(t.pageData).where(inArray(t.pageData.pageId, made.map((p) => p.id)))).map((r) => [r.id, r.data]) : [])
  const vaulted = await orm().select({ section: t.vaultItems.section, label: t.vaultItems.label, createdAt: t.vaultItems.createdAt }).from(t.vaultItems).where(eq(t.vaultItems.userId, u.id)).orderBy(asc(t.vaultItems.section), asc(t.vaultItems.createdAt))
  const accounts = [...(await connectedAccounts(u.id))].map(([service, list]) => ({ service, accounts: list.filter(Boolean) }))
  const forgotten = await memory.forgottenHabits(u.id)
  const bought = await orm().select().from(t.orders).where(eq(t.orders.userId, u.id)).orderBy(asc(t.orders.orderedAt))
  const rules = notes.filter((n) => n.kind === 'rule')
  const kept = notes.filter((n) => n.kind !== 'rule')
  const running = scheds.filter((s) => s.active)
  return {
    about: 'What Impulse keeps for you. Vault items are listed by name only. What is in them stays encrypted and is never put in this file.',
    exportedAt: now.toISOString(),
    summary: [
      `${count(kept.length, 'note')} Impulse remembers about you, and ${count(rules.length, 'house rule')}.`,
      `${count(running.length, 'reminder or routine', 'reminders and routines')} running, and ${scheds.length - running.length} stopped or done.`,
      `${count(made.length, 'page')} Impulse made for you.`,
      `${count(vaulted.length, 'item')} in your vault, by name only.`,
      `${count(accounts.reduce((n, a) => n + Math.max(1, a.accounts.length), 0), 'connected account')}.`,
      ...(bought.length ? [`${count(bought.length, 'order or booking', 'orders and bookings')} Impulse knows of, from what it placed for you and your order emails.`] : []),
      ...(forgotten.length ? [`${count(forgotten.length, 'habit')} you asked Impulse to forget, kept only so it does not learn ${forgotten.length === 1 ? 'it' : 'them'} again.`] : []),
    ],
    account: { name: u.name, phone: u.phone, email: u.email, impulseEmail: u.agentEmail, timeZone: u.timeZone, country: u.country, language: u.language, joined: u.createdAt },
    houseRules: rules.map((n) => ({ rule: n.text, saved: n.updatedAt })),
    // Where each came from: what they said, or which connected account it was read from ("Delete imported data" removes those).
    memories: kept.map((n) => ({ kind: n.kind, about: n.subject, note: n.text, saved: n.updatedAt, from: fromWords(n.source) })),
    schedules: scheds.map((s) => ({
      kind: SCHEDULE_KINDS[s.kind] ?? s.kind,
      title: s.title,
      does: (s.payload as { instructions?: string } | null)?.instructions ?? null,
      when: s.active ? scheduleView(s, u.timeZone).detail : null,
      repeats: s.cron ? (describeCron(s.cron) ?? s.cron) : null,
      status: s.active ? 'running' : 'stopped or done',
      lastWentOff: s.lastRunAt,
      created: s.createdAt,
    })),
    // What people entered on a page (ticks, costs, answers) goes with it: it is part of the page.
    pages: made.map((p) => ({ title: p.title, summary: p.summary, link: pageLink(p), public: p.isPublic, made: p.createdAt, changed: p.updatedAt, ...(entered.has(p.id) ? { entered: entered.get(p.id) } : {}) })),
    vault: vaulted.map((v) => ({ kind: v.section, name: v.label, added: v.createdAt })),
    connectedAccounts: accounts,
    // What they bought and booked, from which "my usual" is read (orders/ledger.ts).
    orders: bought.map((o) => ({
      item: o.item, size: o.variant, quantity: o.quantity, seller: o.seller, total: o.total, ordered: o.orderedAt, orderNumber: o.reference,
      returnBy: o.returnBy, cancelBy: o.cancelBy, status: o.status, refund: o.refund, refundBy: o.refundBy,
      from: o.source === 'task' ? 'placed by Impulse' : 'your email',
    })),
    // A habit they deleted is kept as one sentence, so the daily pass does not learn it again (see memory.forget).
    forgottenHabits: forgotten.map((f) => ({ habit: f.text, forgotten: f.at })),
  }
}

// A POST, so only Impulse's own pages can ask for it (cross-site writes are refused), and each download counts
// towards a few a day: it reads everything they have.
route('POST', '/api/me/export', async (_req, res, ctx) => {
  const u = me(ctx)
  const max = ceilings.exportsPerPersonPerDay()
  if (!(await allow(`export:${u.id}`, max, windows.DAY))) throw new AuthError(`You can download your data ${max} times a day. Try again tomorrow.`, 429)
  const now = new Date()
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="impulse-data-${now.toISOString().slice(0, 10)}.json"` })
  res.end(JSON.stringify(await exportFor(u, now), null, 2))
})

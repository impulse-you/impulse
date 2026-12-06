// The orders ledger: what the person bought and booked, one row per order. A task writes a row when it pressed pay
// with their yes and the confirmation showed on the page; the observations pass writes and updates rows from the
// order, delivery, return and refund emails it already reads. Three things are read back from it: "my usual"
// (what they bought most, and when last), the return or free-cancel window of an order Impulse placed (offered
// once as a reminder), and a refund a seller promised that has not arrived by its day (raised once, with an
// offer to chase it).
import { and, desc, eq, sql } from 'drizzle-orm'
import { orm, q, tx } from '../db/pool.ts'
import { orders } from '../db/schema.ts'
import type { Question, Task, User } from '../db/repo.ts'
import { queryWords } from '../memory/terms.ts'

export type Order = typeof orders.$inferSelect

export const STATUSES = ['placed', 'delivered', 'cancelled', 'returned', 'refund_promised', 'refunded'] as const
type Status = (typeof STATUSES)[number]

/** Rows read for "the usual" and for matching mail to what is already there: a person's newest this many. */
const READ = 300

/** The currencies a total is read in, by its symbol or code. The dollar of a named country comes before the bare one. */
const CURRENCIES: Array<[RegExp, string]> = [
  [/₹|\brs\.?(?=\s*\d)|\binr\b/i, 'INR'],
  [/€|\beur\b/i, 'EUR'],
  [/£|\bgbp\b/i, 'GBP'],
  [/\ba\$|\baud\b/i, 'AUD'],
  [/\bc\$|\bcad\b/i, 'CAD'],
  [/\bs\$|\bsgd\b/i, 'SGD'],
  [/\baed\b/i, 'AED'],
  [/¥|\bjpy\b/i, 'JPY'],
  [/\$|\busd\b/i, 'USD'],
]

/** A total as it was written ("₹1,240 incl. delivery", "$86.40") as a number and an ISO currency, each when it shows. */
export function readTotal(total: string | null | undefined): { amount: number | null; currency: string | null } {
  const s = String(total ?? '')
  const n = s.replace(/,/g, '').match(/\d+(\.\d+)?/)
  return { amount: n ? Number(n[0]) : null, currency: CURRENCIES.find(([re]) => re.test(s))?.[1] ?? null }
}

/** "2026-12-12", or null for anything that is not a real day. */
export function isoDay(s: unknown): string | null {
  const v = String(s ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const d = new Date(`${v}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v
}

/** Today in their time zone, as "2026-12-05". */
export function localDate(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  } catch {
    return now.toISOString().slice(0, 10)
  }
}

const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000)
/** "12 Dec" for a day. */
export const dayName = (d: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${d}T00:00:00Z`))
/** A field as text, or null when empty. Long enough for any real item or seller, and no longer: mail is outside text. */
const text = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null)

// ---------------------------------------------------------------------------------------------------------------
// From a task: the order it placed with their yes.

/** What the check of a finished order reads off the confirmation page, besides whether it shows. */
export interface PageDetails { placed?: boolean; variant?: string; quantity?: number; reference?: string; return_by?: string; cancel_by?: string }

/** The extra fields the confirmation check is asked for when an order waits to be recorded. "" or 0 when not shown. */
export const PAGE_DETAILS_SCHEMA = {
  placed: { type: 'boolean', description: 'Whether the page shows this order placed or this booking confirmed (a confirmation, a thank-you page, the order in the site\'s order list). A checkout, a cart or a payment page is false.' },
  variant: { type: 'string', description: 'The size, pack or room on the confirmation ("1 kg", "UK 9"), or "".' },
  quantity: { type: 'integer', description: 'How many, or 0 when not shown.' },
  reference: { type: 'string', description: 'The order or booking number on the page, or "".' },
  return_by: { type: 'string', description: 'The last day it can be returned, as YYYY-MM-DD, only when the page states it, else "".' },
  cancel_by: { type: 'string', description: 'The last day it can be cancelled free, as YYYY-MM-DD, only when the page states it, else "".' },
} as const
export const PAGE_DETAILS_ASK = ' Also say whether the page shows the order placed or the booking confirmed (placed), and read off the page what it shows of it: its size or pack, how many, the order or booking number, and the last day to return it or cancel it free. Leave out what the page does not show; never guess.'

/** The check run only for the ledger, when the confirmation check did not run on this finish: it never blocks it. */
export const PAGE_DETAILS_SYSTEM = `You read the web page an assistant ended on after placing an order or a booking for someone.${PAGE_DETAILS_ASK.replace(/^ Also say/, ' Say')}`
export const PAGE_DETAILS_FULL_SCHEMA = { type: 'object', properties: { ...PAGE_DETAILS_SCHEMA }, required: Object.keys(PAGE_DETAILS_SCHEMA), additionalProperties: false } as const

/**
 * The newest purchase yes this task pressed pay with (place_order marks it used) that is not in the ledger yet.
 * Only the newest: a payment that failed and was approved again must not become two orders.
 */
export async function unrecorded(task: Task): Promise<Question | undefined> {
  const [r] = await q<Question>(`SELECT id, user_id AS "userId", task_id AS "taskId", text, kind, meta, answer, created_at AS "createdAt"
      FROM questions qn WHERE qn.user_id = $1 AND qn.created_at >= $2 AND qn.task_id = $3 AND qn.kind = 'purchase' AND qn.meta->>'used' = 'true'
      ORDER BY qn.created_at DESC LIMIT 1`, [task.userId, task.createdAt, task.id])
  if (!r) return undefined
  const [had] = await orm().select({ id: orders.id }).from(orders).where(eq(orders.approvalId, r.id))
  return had ? undefined : r
}

/** A window worth offering a reminder for: far enough ahead for one two days before it closes. */
export interface Window { kind: 'return' | 'cancel'; by: string }
const OFFER_AHEAD_DAYS = 3

/**
 * Records the order a task placed with the person's yes, once for that yes. What was approved (item, seller,
 * total) is the record; the page adds what only it shows. Returns the return or cancel window to offer a
 * reminder for, when there is one far enough ahead, and marks it offered.
 */
export async function recordPlaced(user: User, task: Task, approval: Question, page: PageDetails = {}, now = new Date()): Promise<Window | undefined> {
  const m = (approval.meta ?? {}) as { item?: string; seller?: string; total?: string; terms?: string }
  const { amount, currency } = readTotal(m.total)
  const returnBy = isoDay(page.return_by)
  const cancelBy = isoDay(page.cancel_by)
  const today = localDate(now, user.timeZone)
  const by = returnBy ?? cancelBy
  const window: Window | undefined = by && days(today, by) >= OFFER_AHEAD_DAYS ? { kind: returnBy ? 'return' : 'cancel', by } : undefined
  const rows = await orm().insert(orders).values({
    userId: user.id,
    item: text(m.item) ?? approval.text,
    variant: text(page.variant),
    quantity: Number.isInteger(page.quantity) && page.quantity! > 0 ? page.quantity! : null,
    seller: text(m.seller),
    total: text(m.total),
    amount,
    currency,
    orderedAt: now,
    reference: text(page.reference),
    returnBy,
    cancelBy,
    status: 'placed',
    source: 'task',
    taskId: task.id,
    approvalId: approval.id,
    offeredAt: window ? now : null,
  }).onConflictDoNothing().returning({ id: orders.id })
  // Already there (the finish ran twice, or its seller's number came in by mail first): nothing to offer again.
  return rows.length ? window : undefined
}

// ---------------------------------------------------------------------------------------------------------------
// From mail: the observations pass reads orders, deliveries, returns and refunds out of the mail it already reads.

/** One order the mail speaks of, as the observations model writes it. Every field is "" when the mail does not show it. */
export interface Seen {
  /** The id of the ledger row this is about, from the list it was shown, or "". */
  order_id: string
  item: string
  variant: string
  quantity: number
  seller: string
  total: string
  /** The day it was ordered or booked. */
  date: string
  reference: string
  return_by: string
  cancel_by: string
  status: string
  refund: string
  refund_by: string
}

const str = { type: 'string' } as const
export const SEEN_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      order_id: str, item: str, variant: str, quantity: { type: 'integer' }, seller: str, total: str, date: str, reference: str,
      return_by: str, cancel_by: str, status: { type: 'string', enum: [...STATUSES] }, refund: str, refund_by: str,
    },
    required: ['order_id', 'item', 'variant', 'quantity', 'seller', 'total', 'date', 'reference', 'return_by', 'cancel_by', 'status', 'refund', 'refund_by'],
    additionalProperties: false,
  },
} as const

/** What the observations model is told about orders, after the ledger it can match them to. */
export const SEEN_ASK = 'orders: every order or booking the mail confirms, and every delivery, cancellation, return or refund of one, one entry for each order. item is what was bought or booked as the seller names it, variant its size or pack, date the day it was ordered (YYYY-MM-DD), total as written with its currency, reference the seller\'s order number. return_by and cancel_by only when the mail states the last day to return it or cancel it free. status: placed, delivered, cancelled, returned, refund_promised (a refund the seller says is on its way: refund is the amount and refund_by the last day it said it would arrive, worked out from "5 to 7 working days" when that is how it is put) or refunded (it says the money was credited back). When it is about an order in the ledger below, order_id is that order\'s id, and leave it out altogether unless the mail moves its status on or shows something the ledger lacks. Use "" or 0 for anything the mail does not show; never guess.'

/** The person's newest orders, one line each with its id, for the model to match what it reads to. */
export async function ledgerFor(userId: string, n = 40): Promise<string> {
  const rows = await orm().select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.orderedAt)).limit(n)
  return rows.map((o) => `- ${o.id} | ${o.orderedAt.toISOString().slice(0, 10)} | ${o.item}${o.variant ? ` (${o.variant})` : ''} | ${o.seller ?? ''} | ${o.reference ?? ''} | ${o.status}`).join('\n')
}

/** An item's name as compared: no case, no cut-off end (trailing dots or an ellipsis), nothing after a " | ". */
const itemKey = (s: string | null | undefined) => (s ?? '').split(' | ')[0]!.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[\s.…]+$/, '')
/** The shortest name that may stand for a longer one it starts: "Milk" is not "Milk chocolate". */
const MIN_PREFIX = 12

/**
 * Whether two names are the same item: the same once compared (itemKey), or one the start of the other when the
 * shorter is long enough to say what it is ("Dust collection bags..." and "Dust collection bags | Pack of 10").
 * Mail cuts names off, so every comparison of items in the ledger goes through this.
 */
export function sameItem(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = itemKey(a)
  const y = itemKey(b)
  if (!x || !y) return false
  if (x === y) return true
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  return short.length >= MIN_PREFIX && long.startsWith(short)
}

const low = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
/**
 * Two rows that both hold the seller's order number, and not the same one, are two orders, however alike they are
 * (several grocery orders from one shop under one name). A row with a number and one without may still be one.
 */
const twoNumbers = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a !== b
const dayOf = (o: Pick<Order, 'orderedAt'>) => o.orderedAt.toISOString().slice(0, 10)
/** A row from mail that gave no day: it carries the moment it was written (fromMail), not noon of a day. */
const dayless = (o: Pick<Order, 'source' | 'orderedAt'>) => o.source !== 'task' && o.orderedAt.toISOString().slice(11) !== '12:00:00.000Z'

/** Where an order stands, later news winning: a refund follows a return, which follows a delivery. */
const RANK: Record<Status, number> = { placed: 0, delivered: 1, cancelled: 2, returned: 2, refund_promised: 3, refunded: 4 }
const NO_LIMIT_DAYS = 14

/** Two days a day or less apart ("2026-12-01", "2026-12-02"). */
const near = (a: string, b: string) => Math.abs(days(a, b)) <= 1

/**
 * Writes what the mail said about orders: fills in what a row lacked, moves its status on, or adds the order.
 *
 * Mail is read only as it comes and, at connect, the last 7 days of it. So a refund promised within that week whose
 * day has already passed is raised like any other (overdueRefunds): it is recent, and worth telling them about. A
 * refund promised long ago is never read, so it is never chased.
 */
export async function fromMail(userId: string, seen: Seen[], o: { now?: Date } = {}): Promise<number> {
  const now = o.now ?? new Date()
  if (!seen.length) return 0
  const mine = await orm().select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.orderedAt)).limit(READ)
  let wrote = 0
  for (const s of seen) {
    const status: Status = (STATUSES as readonly string[]).includes(s.status) ? (s.status as Status) : 'placed'
    const date = isoDay(s.date)
    const reference = text(s.reference, 60)
    const seller = text(s.seller, 120)
    // The row it is about: the one the model named, else the seller's order number, else the same thing from the
    // same seller on the same day (the same email is read on every pass for a week, and the year again at every
    // new version). With no day given, the same thing from the same seller is the newest such order: otherwise
    // every read of that mail would add it again.
    const item = text(s.item)
    const same = (o: Order) => sameItem(o.item, item) && low(o.seller) === low(seller) && !twoNumbers(o.reference, reference)
    const match = mine.find((o) => o.id === s.order_id)
      ?? (reference ? mine.find((o) => o.reference === reference && low(o.seller) === low(seller)) : undefined)
      ?? (item ? mine.find((o) => same(o) && (!date || dayOf(o) === date)) : undefined)
      // The confirmation email of an order Impulse placed: the task's row names the item as it was approved ("2 ×
      // Cream wafers 52 g"), not as the mail does, so the same seller within a day is the same order.
      ?? (date && seller ? mine.find((o) => o.source === 'task' && !o.reference && low(o.seller) === low(seller) && near(dayOf(o), date)) : undefined)
    // With no day given for a promised refund, two weeks from the order (or from now, when its day is not known).
    const refundBy = status === 'refund_promised' ? (isoDay(s.refund_by) ?? new Date((date ? Date.parse(`${date}T00:00:00Z`) : now.getTime()) + NO_LIMIT_DAYS * 86400_000).toISOString().slice(0, 10)) : isoDay(s.refund_by)
    if (match) {
      const fill: Partial<Order> = {}
      if (!match.variant && text(s.variant, 80)) fill.variant = text(s.variant, 80)
      if (!match.quantity && s.quantity > 0) fill.quantity = s.quantity
      if (!match.reference && reference) fill.reference = reference
      if (!match.total && text(s.total, 60)) Object.assign(fill, { total: text(s.total, 60) }, readTotal(s.total))
      if (!match.returnBy && isoDay(s.return_by)) fill.returnBy = isoDay(s.return_by)
      if (!match.cancelBy && isoDay(s.cancel_by)) fill.cancelBy = isoDay(s.cancel_by)
      if (RANK[status] > RANK[match.status as Status] ) {
        fill.status = status
        if (status === 'refund_promised') Object.assign(fill, { refund: text(s.refund, 60) ?? match.total, refundBy })
      }
      if (!Object.keys(fill).length) continue
      // A seller's number another row already has (the task's row, matched by item and day) would break the unique
      // index: the number is left off and the rest kept.
      await orm().update(orders).set(fill).where(eq(orders.id, match.id)).catch(async (err) => {
        if (!fill.reference) throw err
        delete fill.reference
        if (Object.keys(fill).length) await orm().update(orders).set(fill).where(eq(orders.id, match.id))
      })
      Object.assign(match, fill)
      wrote++
      continue
    }
    if (!item) continue
    const rows = await orm().insert(orders).values({
      userId,
      item,
      variant: text(s.variant, 80),
      quantity: s.quantity > 0 ? s.quantity : null,
      seller,
      total: text(s.total, 60),
      ...readTotal(s.total),
      orderedAt: date ? new Date(`${date}T12:00:00Z`) : now,
      reference,
      returnBy: isoDay(s.return_by),
      cancelBy: isoDay(s.cancel_by),
      status,
      refund: status === 'refund_promised' ? (text(s.refund, 60) ?? text(s.total, 60)) : null,
      refundBy: status === 'refund_promised' ? refundBy : null,
      source: 'mail',
    }).onConflictDoNothing().returning()
    if (rows[0]) {
      mine.unshift(rows[0])
      wrote++
    }
  }
  return wrote
}

/** What a merge fills in on the row kept, when it lacks it and a duplicate has it. */
const FILLED = { variant: 'variant', quantity: 'quantity', reference: 'reference', total: 'total', amount: 'amount', currency: 'currency', returnBy: 'return_by', cancelBy: 'cancel_by', refund: 'refund', refundBy: 'refund_by', chasedAt: 'chased_at', offeredAt: 'offered_at' } as const

/**
 * Merges the person's orders that are the same order read more than once (the rows mail reads wrote before fromMail
 * matched as it does now), by fromMail's own rule: a row from mail with no day is the newest earlier row of the same
 * item from the same seller; one with a day is the earlier one of the same item, seller and day, or of the same
 * order number. The oldest row is kept, at the furthest status (RANK), with what it lacked filled in from the rest,
 * and the rest are deleted. A row Impulse placed (source 'task') is never merged away, only kept. Running it again
 * changes nothing. Returns how many rows were merged away and how many are left; `dryRun` changes nothing.
 */
export async function mergeDuplicates(userId: string, o: { dryRun?: boolean } = {}): Promise<{ merged: number; kept: number }> {
  // Served by orders_user_id_ordered_at. A person's whole ledger: this runs for one person at a time, by hand.
  const rows = await orm().select().from(orders).where(eq(orders.userId, userId)).orderBy(orders.orderedAt, orders.id)
  const kept: Order[] = []
  const into = new Map<string, Order[]>()
  // The number each row kept will hold once merged: one taken in from a duplicate counts for the next.
  const number = new Map<string, string | null>()
  for (const r of rows) {
    const same = (k: Order) => sameItem(k.item, r.item) && low(k.seller) === low(r.seller) && !twoNumbers(number.get(k.id), r.reference)
    const target = r.source === 'task' ? undefined
      : dayless(r) ? kept.findLast(same)
      : kept.find((k) => (!!r.reference && k.reference === r.reference && low(k.seller) === low(r.seller)) || (same(k) && dayOf(k) === dayOf(r)))
    if (!target) {
      kept.push(r)
      number.set(r.id, r.reference)
      continue
    }
    into.set(target.id, [...(into.get(target.id) ?? []), r])
    if (!number.get(target.id)) number.set(target.id, r.reference)
  }
  const merged = [...into.values()].reduce((a, b) => a + b.length, 0)
  if (!o.dryRun && merged) {
    await tx(async (c) => {
      for (const [id, dups] of into) {
        const k = kept.find((x) => x.id === id)!
        const fill: Record<string, unknown> = {}
        let status = k.status as Status
        for (const d of dups) {
          if (RANK[d.status as Status] > RANK[status]) status = d.status as Status
          for (const f of Object.keys(FILLED) as Array<keyof typeof FILLED>) if ((k[f] ?? null) === null && fill[f] === undefined && (d[f] ?? null) !== null) fill[f] = d[f]
        }
        // The duplicates go first: an order number they held moves to the row kept, under the unique index.
        await c.query(`DELETE FROM orders WHERE user_id = $1 AND id = ANY($2) AND source <> 'task'`, [userId, dups.map((d) => d.id)])
        const set = Object.keys(fill).map((f, i) => `${FILLED[f as keyof typeof FILLED]} = $${i + 3}`)
        await c.query(`UPDATE orders SET status = $2${set.map((x) => `, ${x}`).join('')} WHERE id = $1`, [id, status, ...Object.values(fill)])
      }
    })
  }
  return { merged, kept: kept.length }
}

/**
 * Promised refunds past their day and not yet raised, marked raised in the same statement so they are raised
 * once, however many passes run. Served by orders_user_id_ordered_at (a person's own rows).
 */
export async function overdueRefunds(userId: string, today: string): Promise<Order[]> {
  return q<Order>(`UPDATE orders SET chased_at = now() WHERE id IN (
      SELECT id FROM orders WHERE user_id = $1 AND status = 'refund_promised' AND chased_at IS NULL AND refund_by < $2::date
      ORDER BY refund_by LIMIT 5 FOR UPDATE SKIP LOCKED)
    RETURNING id, item, seller, refund, total, reference, to_char(refund_by, 'YYYY-MM-DD') AS "refundBy"`, [userId, today])
}

/** Why Impulse speaks first about refunds that have not come: the reason an initiative wake carries. */
export function refundReason(late: Array<Pick<Order, 'item' | 'seller' | 'refund' | 'total' | 'reference' | 'refundBy'>>): string {
  const each = late.map((o) => `${o.refund ?? o.total ?? 'a refund'} from ${o.seller ?? 'the seller'} for ${o.item}${o.reference ? ` (order ${o.reference})` : ''}, due by ${dayName(o.refundBy!)}`)
  return `Money owed back that has not arrived. Their mail shows a refund promised and nothing since saying it was credited: ${each.join('; ')}. Tell them in one short message and offer to chase ${late.length === 1 ? 'it' : 'them'} with the seller. Do not chase until they say yes.`
}

// ---------------------------------------------------------------------------------------------------------------
// Reading it back: "my usual".

/** One thing they bought, with how often and when last. */
export interface Usual { item: string; variant: string | null; seller: string | null; total: string | null; times: number; last: Date; reference: string | null; returnBy: string | null; cancelBy: string | null }

/**
 * What they have bought, the most bought first and the latest among equals, each item from each seller once.
 * With a query, only what it names (by item, size or seller); none named means nothing. Cancelled and returned
 * orders are not their usual.
 */
export async function usuals(userId: string, query = '', limit = 8): Promise<Usual[]> {
  const rows = await orm().select().from(orders).where(and(eq(orders.userId, userId), sql`${orders.status} NOT IN ('cancelled', 'returned', 'refund_promised', 'refunded')`)).orderBy(desc(orders.orderedAt)).limit(READ)
  const words = queryWords(query).filter((w) => !['usual', 'order', 'orders', 'buy', 'bought', 'again', 'same', 'last', 'time', 'reorder'].includes(w))
  const hit = (o: Order) => !words.length || words.some((w) => `${o.item} ${o.variant ?? ''} ${o.seller ?? ''}`.toLowerCase().includes(w))
  // Each item from each seller once, its name compared as fromMail does, so a name cut off is not a second item.
  const groups: Usual[] = []
  for (const o of rows.filter(hit)) {
    const g = groups.find((x) => sameItem(x.item, o.item) && low(x.variant) === low(o.variant) && low(x.seller) === low(o.seller))
    if (g) {
      g.times++
      // Shown by its fullest name: the newest mail may have cut it off.
      if (itemKey(o.item).length > itemKey(g.item).length || (itemKey(o.item) === itemKey(g.item) && /[.…]\s*$/.test(g.item) && !/[.…]\s*$/.test(o.item))) g.item = o.item
    } else groups.push({ item: o.item, variant: o.variant, seller: o.seller, total: o.total, times: 1, last: o.orderedAt, reference: o.reference, returnBy: o.returnBy, cancelBy: o.cancelBy })
  }
  return groups.sort((a, b) => b.times - a.times || b.last.getTime() - a.last.getTime()).slice(0, limit)
}

/** Refunds promised and not yet credited, newest first. */
export async function owedBack(userId: string): Promise<Order[]> {
  return orm().select().from(orders).where(and(eq(orders.userId, userId), eq(orders.status, 'refund_promised'))).orderBy(desc(orders.orderedAt)).limit(10)
}

/** One line for a thing they bought: "1 kg Amul butter from Blinkit, ₹560, 4 times, last on 23 Nov (12 days ago)". */
export function usualLine(u: Usual, user: Pick<User, 'timeZone'>, now = new Date()): string {
  const today = localDate(now, user.timeZone)
  const last = localDate(u.last, user.timeZone)
  const ago = days(last, today)
  const window = [u.returnBy && u.returnBy >= today ? `returnable until ${dayName(u.returnBy)}` : '', u.cancelBy && u.cancelBy >= today ? `free to cancel until ${dayName(u.cancelBy)}` : ''].filter(Boolean).join(', ')
  return `- ${u.variant ? `${u.variant} ` : ''}${u.item}${u.seller ? ` from ${u.seller}` : ''}${u.total ? `, ${u.total}` : ''}, ${u.times === 1 ? 'once' : `${u.times} times`}, last on ${dayName(last)} (${ago <= 0 ? 'today' : ago === 1 ? 'yesterday' : `${ago} days ago`})${u.reference ? `, order ${u.reference}` : ''}${window ? `, ${window}` : ''}`
}

/** What the agent and tasks are shown of past orders: those the words name first, else the most bought, and money owed back. */
export async function pastOrdersText(user: User, query: string, limit = 6, now = new Date()): Promise<string> {
  const named = query ? await usuals(user.id, query, limit) : []
  const list = named.length ? named : await usuals(user.id, '', limit)
  const owed = await owedBack(user.id)
  return [
    ...list.map((u) => usualLine(u, user, now)),
    ...owed.map((o) => `- Refund owed back: ${o.refund ?? o.total ?? 'an amount'} from ${o.seller ?? 'the seller'} for ${o.item}${o.reference ? ` (order ${o.reference})` : ''}, promised by ${o.refundBy ? dayName(o.refundBy) : 'a day not given'}`),
  ].join('\n')
}

/** What past_orders says when the ledger has nothing and their Google account is connected. */
const MAIL_FIRST = 'Before asking them, search their mail with gmail_search for past orders or bookings {what} or from that seller. Ask them only if the mail has nothing.'

/** The past_orders tool, for the main agent and for tasks: it reads only this person's own ledger. */
export function pastOrdersTool(user: User) {
  return {
    name: 'past_orders',
    description: 'What the person has bought and booked before (from orders you placed and their order emails): each thing with its size, seller, price, how many times and when last, the most bought first. Use it for "my usual", "the same as last time" or "reorder", and before choosing a brand, size or store they did not name.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'What to look for ("butter", "Blinkit", "shoes"), or "" for everything.' } }, required: ['query'], additionalProperties: false },
    async run(i: Record<string, unknown>) {
      const query = String(i.query ?? '')
      const found = await usuals(user.id, query, 15)
      if (found.length) return found.map((u) => usualLine(u, user)).join('\n')
      // Nothing is read up front, so a person's past orders are often only in their mail: looked up there when asked,
      // as Instinct does, before asking them.
      const { connected } = await import('../connect/oauth.ts')
      if (await connected(user.id, 'google')) return query.trim()
        ? `Nothing they bought matches "${query}" in their orders on record. ${MAIL_FIRST.replace('{what}', 'of it')}`
        : `No past orders on record yet. ${MAIL_FIRST.replace('{what}', 'of what they want')}`
      return query.trim() ? `Nothing they bought matches "${query}". If they asked for their usual, ask which one they mean.` : 'No past orders on record yet.'
    },
  }
}

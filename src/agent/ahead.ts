// A yes given in advance: "buy it when it's back", "book it when the presale opens, don't check with me". The
// person says yes once, now, to exactly what will be bought: the item, the seller, the most it may cost in all,
// how it is paid and until when. It belongs to the watch or schedule set up to buy it, or else to the first task
// started with it, so no other task can spend it on something else at the same shop (the item itself is not
// compared in code). A task that finds it can be bought uses that yes once, and only for that:
// the page's total is still checked against the most they allowed (task.ts place_order). Anything else, a yes
// used, past its end date, or a purchase that differs from it, is asked about as any purchase is.
import type { Tool } from './claude.ts'
import type { User } from '../db/repo.ts'
import { askYes, yesFor, type Where } from '../connect/consent.ts'
import { currencyOfCountry, priceOf } from '../money.ts'
import { q } from '../db/pool.ts'

/** The kind of question a yes in advance is. */
export const AHEAD = 'purchase_ahead'
/** The longest a yes in advance may last. */
const LONGEST_MS = 365 * 86400_000

export const PAYMENTS = ['saved_at_merchant', 'merchant_wallet', 'vault_card', 'cash_on_delivery', 'pay_at_property'] as const

/** How it will be paid, as a line of the ask. */
function payingLine(payment: string, seller: string, savedCard?: string): string {
  if (payment === 'merchant_wallet') return `Paying from your wallet balance on ${seller}`
  // Whether its code is saved is known only when it is bought: a card without one gets a link for it then.
  if (payment === 'vault_card') return 'Paying with your card saved in your vault'
  if (payment === 'cash_on_delivery') return 'Paying cash on delivery'
  if (payment === 'pay_at_property') return 'Nothing is charged now, you pay at the hotel'
  return savedCard ? `Paying with your ${savedCard} saved on ${seller}` : 'Paying with the card saved in your account there'
}

/** The message that asks for a yes in advance, one thing a line and no colons. */
export function aheadAsk(a: { item: string; seller: string; max: string; payment: string; savedCard?: string; until: Date; timeZone: string }): string {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: a.timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(a.until)
  const card = a.payment === 'saved_at_merchant' || a.payment === 'vault_card'
  return [
    'Buy it later without asking',
    a.item.replace(/\.$/, ''),
    `From ${a.seller}`,
    `Up to ${a.max} in total`,
    payingLine(a.payment, a.seller, a.savedCard),
    `Until ${day}`,
    '',
    `I'll buy it once, as soon as it can be bought, and tell you when it's done. If it costs more, I'll ask you first.${card ? ' Your bank may still ask you for a code then, especially in India, so keep your phone near.' : ''} Reply 👍 to say yes now.`,
  ].join('\n')
}

/** The main agent's tool that asks for a yes in advance. */
export function aheadTool(user: User, at: Where): Tool {
  return {
    name: 'request_advance_purchase_approval',
    description: 'Only when the person explicitly says to buy or book something later without checking in with them again (a presale, a restock, "book it when it opens, don\'t ask me"): show them exactly what they are saying yes to ahead of time, and record their yes. Nothing is bought now. Once they say yes (👍 on it, or in words, which you record with record_answer), put the approval id in the instructions of the watch or schedule that buys it, and in the task it starts when it goes off, which gives it to request_purchase_approval as advance_approval_id. It belongs to the first watch, schedule or task given its id, works for no other, and is used once.',
    input_schema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: 'What will be bought, with size and quantity, e.g. "Nike Pegasus 41, UK 9, 1 pair".' },
        seller: { type: 'string' },
        max_total: { type: 'string', description: 'The most it may cost in all, with its currency, e.g. "₹12,000" or "$150".' },
        payment: { type: 'string', enum: [...PAYMENTS] },
        saved_card: { type: 'string', description: 'For saved_at_merchant, the card saved at the shop, as the site names it ("Visa ending 4242"), when known.' },
        until: { type: 'string', description: 'The last day it may be bought, in their time ("YYYY-MM-DD", or "YYYY-MM-DD HH:MM").' },
      },
      required: ['item', 'seller', 'max_total', 'payment', 'until'],
      additionalProperties: false,
    },
    async run(i) {
      const max = String(i.max_total).trim()
      if (!priceOf(max, currencyOfCountry(user.country))) return 'Not asked. Give max_total with its currency (₹12,000, $150, €95).'
      if (!PAYMENTS.includes(String(i.payment) as (typeof PAYMENTS)[number])) return 'Not asked. payment must be one of ' + PAYMENTS.join(', ')
      const { localToDate } = await import('./tools.ts')
      const raw = String(i.until).trim()
      // A day alone lasts to its end.
      const until = localToDate(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw} 23:59` : raw, user.timeZone)
      if (!Number.isFinite(until.getTime()) || until.getTime() <= Date.now()) return 'Not asked. until must be a day still to come.'
      if (until.getTime() - Date.now() > LONGEST_MS) return 'Not asked. A yes in advance lasts at most a year: give an earlier until.'
      const savedCard = typeof i.saved_card === 'string' && i.saved_card.trim() ? i.saved_card.trim() : undefined
      const item = String(i.item).trim()
      const seller = String(i.seller).trim()
      const text = aheadAsk({ item, seller, max, payment: String(i.payment), ...(savedCard ? { savedCard } : {}), until, timeZone: user.timeZone })
      const r = await askYes(user.id, { text, kind: AHEAD, summary: `buying ${item} from ${seller} later, up to ${max}`, meta: { item, seller, max, payment: i.payment, ...(savedCard ? { saved_card: savedCard } : {}), until: until.toISOString() } }, at)
      if ('blocked' in r) return `Not shown to them (${r.blocked}), so there is no yes.`
      return `Shown to them for a yes ahead of time (approval ${r.id}). Nothing is bought. Once they say yes, set up the watch or schedule with approval id ${r.id} in its instructions. End your turn now.`
    },
  }
}

const IDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/**
 * Binds the yeses ahead of time that `text` names to what was just made from it: a watch or schedule, or a task.
 * The first to name one takes it. A task started when that schedule went off (`fired`, the schedules whose time
 * woke the turn) may use it too.
 */
export async function bindAhead(userId: string, text: string, to: { schedule: string } | { task: string; fired?: string[] | undefined }): Promise<void> {
  for (const id of new Set(text.match(IDS) ?? [])) {
    const owner = 'schedule' in to ? { schedule: to.schedule } : { task: to.task }
    await q(`UPDATE questions SET meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('for', $3::jsonb) WHERE id = $1 AND user_id = $2 AND kind = $4 AND meta->'for' IS NULL`, [id, userId, JSON.stringify(owner), AHEAD])
    if ('task' in to && to.fired?.length) {
      await q(`UPDATE questions SET meta = jsonb_set(meta, '{tasks}', coalesce(meta->'tasks', '[]'::jsonb) || to_jsonb($3::text)) WHERE id = $1 AND user_id = $2 AND kind = $4 AND meta->'for'->>'schedule' = ANY($5::text[])`, [id, userId, to.task, AHEAD, to.fired])
    }
  }
}

const same = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()

/**
 * Whether a yes in advance covers this purchase: theirs, given, unused, not past its end, for this task, from the same seller,
 * paid the same way, and costing no more than they allowed. Returns what it covers, or why not, in words for
 * the person.
 */
export async function aheadCovers(userId: string, id: string, taskId: string, p: { seller: unknown; payment: unknown; total: unknown }, own: string | undefined, now = Date.now()): Promise<{ id: string; max: string } | { not: string }> {
  const y = await yesFor(userId, id, AHEAD, 'buying this ahead of time')
  if ('refused' in y) return { not: /already used/.test(y.refused) ? 'You said yes to this ahead of time, and that yes was used already, so I\'m checking with you.' : 'I\'m checking with you before I buy it.' }
  const m = y.meta
  if (Date.parse(String(m.until)) < now) return { not: 'Your yes ahead of time has run out, so I\'m checking with you.' }
  // Only the task it was set up for: the one first started with it, or one its own watch or schedule started.
  const mine = m.for?.task === taskId || (Array.isArray(m.tasks) && m.tasks.includes(taskId))
  if (!mine || !same(m.seller, p.seller) || !same(m.payment, p.payment)) return { not: 'This is not quite what you said yes to ahead of time, so I\'m checking with you.' }
  const max = priceOf(String(m.max), own)
  const total = priceOf(String(p.total), own)
  if (!max || !total || total.currency !== max.currency || total.amount > max.amount + 1) return { not: `This costs more than the ${m.max} you said yes to ahead of time, so I'm checking with you.` }
  return { id: y.id, max: String(m.max) }
}

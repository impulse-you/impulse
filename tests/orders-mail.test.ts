// The orders ledger filled from mail (src/connect/observe.ts with src/orders/ledger.ts): the observations pass
// already reads order, delivery and refund emails, and now writes what they say of orders into the ledger, and
// raises once a refund the seller promised that never came. Gmail is a stand-in; the model is scripted.
import { hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { observe } from '../src/connect/observe.ts'
import { runStep } from '../src/connect/read.ts'
import type { Seen } from '../src/orders/ledger.ts'

beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  if (hasDb) await closeDb()
})

function gmail(subjects: string[]) {
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages?', () => jsonResponse({ messages: subjects.map((_, i) => ({ id: `m${i}` })) }))
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages/', (req) => {
    const id = new URL(req.url).pathname.split('/').pop()!
    const subject = subjects[Number(id.slice(1))]
    return jsonResponse({ id, threadId: `t-${id}`, snippet: subject, payload: { headers: [{ name: 'Subject', value: subject }, { name: 'From', value: 'orders@shop.example' }, { name: 'Date', value: 'Tue, 1 Dec 2026 10:00:00 +0000' }] } })
  })
  on('https://www.googleapis.com/calendar/v3/', () => jsonResponse({ items: [] }))
}
const seen = (o: Partial<Seen>): Seen => ({ order_id: '', item: '', variant: '', quantity: 0, seller: '', total: '', date: '', reference: '', return_by: '', cancel_by: '', status: 'placed', refund: '', refund_by: '', ...o })
const read = (orders: Seen[], observations: Array<{ text: string }> = []) => ({ observations, highlight: '', orders })
const ledger = (userId: string) => q<Record<string, unknown>>(`SELECT item, variant, quantity, seller, total, amount, currency, reference, to_char(ordered_at, 'YYYY-MM-DD') AS day, to_char(return_by, 'YYYY-MM-DD') AS return_by, status, refund, to_char(refund_by, 'YYYY-MM-DD') AS refund_by, source, chased_at FROM orders WHERE user_id = $1 ORDER BY ordered_at, item`, [userId])
/** A time zone where it is now about `hour` o'clock, so a test does not depend on when it runs. */
const zoneAt = (hour: number) => {
  let off = hour - new Date().getUTCHours()
  if (off > 14) off -= 24
  if (off < -12) off += 24
  return off === 0 ? 'Etc/GMT' : `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`
}
const raised = async (userId: string) => (await events.take(userId)).filter((e) => e.kind === 'initiative')

test('order emails fill the ledger once, however often the same mail is read', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  gmail(['Your order of running shoes is confirmed', 'Your butter order'])
  const shoes = seen({ item: 'Trail running shoes', variant: 'UK 9', quantity: 1, seller: 'Run Shop', total: '£89.00', date: '2026-11-28', reference: 'RS-7781', return_by: '2026-12-28' })
  const butter = seen({ item: 'Amul butter', variant: '500 g', seller: 'Blinkit', total: '₹285', date: '2026-11-30' })
  const model = new ScriptedModel([], [read([shoes, butter]), read([shoes, butter])]).install()
  await observe(u.id, 'google')
  const system = String(model.decisions[0]!.system)
  assert.match(system, /money owed back \(a refund promised and not yet credited, the same payment charged twice\), return windows about to close/, 'the three money items are on the list')
  assert.match(system, /orders: every order or booking the mail confirms/)
  assert.match(String(model.decisions[0]!.messages[0]!.content), /Their orders in the ledger \(id \| day \| item \| seller \| order number \| status\):\n\(none\)/)
  // The next read sees the same week of mail and is shown the ledger it can match to.
  await observe(u.id, 'google')
  model.done()
  assert.match(String(model.decisions[1]!.messages[0]!.content), /- [0-9a-f-]{36} \| 2026-11-30 \| Amul butter \(500 g\) \| Blinkit \|  \| placed\n- [0-9a-f-]{36} \| 2026-11-28 \| Trail running shoes \(UK 9\) \| Run Shop \| RS-7781 \| placed/)
  const rows = await ledger(u.id)
  assert.equal(rows.length, 2, 'one row each, not one per read')
  assert.deepEqual(rows.map((r) => [r.item, r.variant, r.seller, r.amount, r.currency, r.reference, r.day, r.return_by, r.status, r.source]), [
    ['Trail running shoes', 'UK 9', 'Run Shop', 89, 'GBP', 'RS-7781', '2026-11-28', '2026-12-28', 'placed', 'mail'],
    ['Amul butter', '500 g', 'Blinkit', 285, 'INR', null, '2026-11-30', null, 'placed', 'mail'],
  ])
})

test('later mail moves an order on and fills in what it lacked, and an order with nothing named is skipped', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  gmail(['Order confirmed', 'Delivered', 'Refund'])
  new ScriptedModel([], [read([seen({ item: 'Desk lamp', seller: 'HomeCo', date: '2026-11-20', reference: 'H-1' }), seen({ seller: 'Nobody' })])]).install()
  await observe(u.id, 'google')
  const [lamp] = await q<{ id: string }>(`SELECT id FROM orders WHERE user_id = $1`, [u.id])
  // Delivered, with its size and total now known; then a line about the same order by number only.
  new ScriptedModel([], [read([
    seen({ order_id: lamp!.id, item: 'Desk lamp', variant: 'Brass', quantity: 1, total: '$40', status: 'delivered', return_by: '2026-12-20', cancel_by: '2026-11-21' }),
    seen({ item: 'Desk lamp', seller: 'homeco', reference: 'H-1', status: 'placed' }),
  ])]).install()
  await observe(u.id, 'google')
  let [row] = await ledger(u.id)
  assert.deepEqual([row!.variant, row!.total, row!.amount, row!.status, row!.return_by], ['Brass', '$40', 40, 'delivered', '2026-12-20'], 'filled in, and an older status does not move it back')
  // Returned, then a refund promised with no day given: it is given two weeks.
  new ScriptedModel([], [read([seen({ item: 'Desk lamp', seller: 'HomeCo', reference: 'H-1', status: 'refund_promised' })])]).install()
  await observe(u.id, 'google')
  ;[row] = await ledger(u.id)
  assert.equal(row!.status, 'refund_promised')
  assert.equal(row!.refund, '$40', 'the refund is the total when the mail does not say')
  assert.equal(row!.refund_by, new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10))
  assert.equal((await ledger(u.id)).length, 1, 'an entry naming no item and matching nothing is left out')
})

test('a refund promised and not credited by its day is raised once, in their day, with an offer to chase it', opts, async () => {
  const { u } = await person({ timeZone: zoneAt(2) })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  gmail(['Your refund is on its way'])
  const late = seen({ item: 'Wireless earbuds', seller: 'GadgetHub', total: '€59', date: '2026-11-01', reference: 'GH-55', status: 'refund_promised', refund: '€59', refund_by: '2026-11-15' })
  const coming = seen({ item: 'Phone case', seller: 'GadgetHub', total: '€12', date: '2026-11-02', reference: 'GH-56', status: 'refund_promised', refund: '€12', refund_by: '2099-01-01' })
  const model = new ScriptedModel([], [read([late, coming]), read([]), read([late, coming])]).install()
  // At two in the morning their time it would only be held by the quiet hours: it waits for a read in the day.
  await observe(u.id, 'google')
  assert.deepEqual(await raised(u.id), [])
  assert.equal((await ledger(u.id))[0]!.chased_at, null, 'not taken at night')
  await q(`UPDATE users SET time_zone = $2 WHERE id = $1`, [u.id, zoneAt(14)])
  await observe(u.id, 'google')
  const [told] = await raised(u.id)
  assert.equal((told!.payload as { kind: string }).kind, 'mail')
  assert.equal((told!.payload as { reason: string }).reason, 'Money owed back that has not arrived. Their mail shows a refund promised and nothing since saying it was credited: €59 from GadgetHub for Wireless earbuds (order GH-55), due by 15 Nov. Tell them in one short message and offer to chase it with the seller. Do not chase until they say yes.')
  // The next read finds it still not credited and says nothing more.
  await observe(u.id, 'google')
  model.done()
  assert.deepEqual(await raised(u.id), [], 'raised once only')
  const rows = await ledger(u.id)
  assert.deepEqual(rows.map((r) => [r.item, !!r.chased_at]), [['Wireless earbuds', true], ['Phone case', false]], 'one not yet due is left for later')
})

test('a refund credited in time is not raised, and someone who turned mail check-ins off is not told', opts, async () => {
  const { u } = await person({ timeZone: zoneAt(14) })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  gmail(['Refund credited'])
  const promised = seen({ item: 'Jacket', seller: 'Coats', total: '$120', date: '2026-11-01', reference: 'C-9', status: 'refund_promised', refund_by: '2026-11-10' })
  new ScriptedModel([], [read([promised, { ...promised, status: 'refunded' }])]).install()
  await observe(u.id, 'google')
  assert.deepEqual(await raised(u.id), [])
  assert.equal((await ledger(u.id))[0]!.status, 'refunded')

  const { u: quiet } = await person({ timeZone: zoneAt(14) })
  await q(`UPDATE users SET proactive = '{"off":["mail"]}' WHERE id = $1`, [quiet.id])
  await saveTokens(quiet.id, 'google', { access_token: 'tok' }, 'q@gmail.com')
  new ScriptedModel([], [read([promised])]).install()
  await observe(quiet.id, 'google')
  assert.deepEqual(await raised(quiet.id), [])
  assert.equal((await ledger(quiet.id))[0]!.chased_at !== null, true, 'marked, so it is not raised later either')
})

test('the read of the past year fills the ledger too, so "my usual" works from the first day, and raises no old refund', opts, async () => {
  const { u } = await person({ timeZone: zoneAt(14) })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  gmail(['Order delivered', 'Order placed'])
  const butter = (date: string, status = 'placed') => seen({ item: 'Amul butter', variant: '500 g', seller: 'Blinkit', total: '₹285', date, status })
  // Mail comes newest first: the delivery is listed before its order.
  const oldRefund = seen({ item: 'Kettle', seller: 'HomeCo', total: '$30', date: '2026-03-01', status: 'refund_promised' })
  // The year's mail, then the travel profile from it (nothing here), then the regular read.
  const model = new ScriptedModel([], [{ observations: [{ text: 'Ordered butter on 2 Nov' }], orders: [butter('2026-11-02', 'delivered'), butter('2026-11-02'), butter('2026-10-20'), oldRefund] }, { seat: '', meal: '', airlines: '', hotel_areas: '', loyalty: [] }, read([])]).install()
  assert.equal((await runStep(u.id, 'me@gmail.com', 'mail')).status, 'ran')
  const system = String(model.decisions[0]!.system)
  assert.match(system, /order_id is always ""\. Use "" or 0/, 'no ledger to match to in the past year')
  const rows = await ledger(u.id)
  assert.deepEqual(rows.map((r) => [r.item, r.day, r.status, r.refund_by]), [['Kettle', '2026-03-01', 'refund_promised', '2026-03-15'], ['Amul butter', '2026-10-20', 'placed', null], ['Amul butter', '2026-11-02', 'delivered', null]], 'a refund with no day given is due two weeks from its order')
  // The regular read that follows does not raise a refund promised months ago.
  await observe(u.id, 'google')
  model.done()
  assert.deepEqual(await raised(u.id), [])
})

test('the confirmation email of an order Impulse placed is the same order, not a second one', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  gmail(['Your QuickMart order'])
  const today = new Date().toISOString().slice(0, 10)
  await q(`INSERT INTO orders (id, user_id, item, seller, total, ordered_at, source) VALUES (gen_random_uuid()::text, $1, '2 × Cream wafers 52 g', 'QuickMart', '₹55 incl. delivery', now(), 'task')`, [u.id])
  const model = new ScriptedModel([], [read([seen({ item: 'Cream wafers', variant: '52 g', quantity: 2, seller: 'Quickmart', total: '₹55', date: today, reference: 'Q-77', status: 'delivered' })])]).install()
  await observe(u.id, 'google')
  model.done()
  assert.match(String(model.decisions[0]!.system), /leave it out altogether unless the mail moves its status on or shows something the ledger lacks/)
  const rows = await ledger(u.id)
  assert.deepEqual(rows.map((r) => [r.item, r.reference, r.status, r.source]), [['2 × Cream wafers 52 g', 'Q-77', 'delivered', 'task']])
})

test('what mail says of an order is kept short: it is outside text the agent is shown', opts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  gmail(['Order'])
  new ScriptedModel([], [read([seen({ item: `Lamp ${'x'.repeat(500)}`, variant: 'v'.repeat(300), seller: 's'.repeat(300), total: '$1 ' + 't'.repeat(200), date: '2026-11-01', reference: 'R'.repeat(100) })])]).install()
  await observe(u.id, 'google')
  const [row] = await ledger(u.id)
  assert.deepEqual([String(row!.item).length, String(row!.variant).length, String(row!.seller).length, String(row!.total).length, String(row!.reference).length], [200, 80, 120, 60, 60])
})

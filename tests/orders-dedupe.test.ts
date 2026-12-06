// The ledger is read from mail again and again (each look at new mail, and the regular look at the last week): an order
// it already holds must never be added a second time, even when the mail gives no day and no order number, or names
// the item cut off. Duplicates already written are merged by mergeDuplicates (scripts/dedupe-orders.ts).
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { fromMail, mergeDuplicates, sameItem, usuals, type Seen } from '../src/orders/ledger.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

let n = 0
const someone = async () => (await users.create(`+4479000013${String(++n).padStart(2, '0')}`, { status: 'active', timeZone: 'Europe/London', agentEmail: `dd${n}@mail.impulse.you` })).id
const seen = (o: Partial<Seen>): Seen => ({ order_id: '', item: '', variant: '', quantity: 0, seller: '', total: '', date: '', reference: '', return_by: '', cancel_by: '', status: 'placed', refund: '', refund_by: '', ...o })
const ledger = (userId: string) => q<{ item: string; seller: string | null; status: string; day: string; reference: string | null; total: string | null; source: string }>(`SELECT item, seller, status, to_char(ordered_at, 'YYYY-MM-DD') AS day, reference, total, source FROM orders WHERE user_id = $1 ORDER BY ordered_at, item`, [userId])

test('item names are the same when they differ only in case, a cut-off end or what follows a bar', () => {
  assert.ok(sameItem('Dust collection bags', 'Dust collection bags...'))
  assert.ok(sameItem('Dust collection bags', 'dust collection bags…'))
  assert.ok(sameItem('Dust collection bags for the vacuum', 'Dust collection bags'))
  assert.ok(sameItem('Dust collection bags | Pack of 10', 'DUST COLLECTION BAGS.'))
  assert.ok(sameItem('Milk', 'milk'), 'a short name matches itself')
  assert.ok(!sameItem('Milk', 'Milk chocolate'), 'a short name is not a start of a longer one')
  assert.ok(!sameItem('Dust collection bags', 'Dust collection brush'))
  assert.ok(!sameItem('', 'Dust collection bags'))
})

test('an order with no day and no number, read again, adds nothing', opts, async () => {
  const u = await someone()
  const bags = seen({ item: 'Dust collection bags', seller: 'Home Store', total: '£12' })
  assert.equal(await fromMail(u, [bags]), 1)
  assert.equal(await fromMail(u, [bags]), 0)
  assert.equal(await fromMail(u, [{ ...bags, item: 'Dust collection bags...' }]), 0, 'nor when the name is cut off')
  assert.equal((await ledger(u)).length, 1)
})

test('a cut-off name matches the order of the same day', opts, async () => {
  const u = await someone()
  await fromMail(u, [seen({ item: 'Noise cancelling headphones | Black', seller: 'Sound Shop', date: '2026-11-20' })])
  assert.equal(await fromMail(u, [seen({ item: 'Noise cancelling headph...', seller: 'Sound Shop', date: '2026-11-20', reference: 'SS-1' })]), 1)
  assert.deepEqual((await ledger(u)).map((o) => [o.item, o.reference]), [['Noise cancelling headphones | Black', 'SS-1']], 'filled in, not added')
})

test('a delivery with no day moves the placed order on, with no second row', opts, async () => {
  const u = await someone()
  await fromMail(u, [seen({ item: 'Dust collection bags', seller: 'Home Store', date: '2026-11-20', total: '£12' })])
  await fromMail(u, [seen({ item: 'Dust collection bags...', seller: 'Home Store', status: 'delivered' })])
  assert.deepEqual((await ledger(u)).map((o) => [o.item, o.status, o.day]), [['Dust collection bags', 'delivered', '2026-11-20']])
  // News that is not further on changes nothing.
  assert.equal(await fromMail(u, [seen({ item: 'Dust collection bags', seller: 'Home Store', status: 'placed' })]), 0)
})

test('the same item ordered on two given days stays two orders, and a day-less mail is about the newest', opts, async () => {
  const u = await someone()
  await fromMail(u, [seen({ item: 'Dust collection bags', seller: 'Home Store', date: '2026-10-01' })])
  await fromMail(u, [seen({ item: 'Dust collection bags', seller: 'Home Store', date: '2026-11-20' })])
  assert.equal((await ledger(u)).length, 2)
  await fromMail(u, [seen({ item: 'Dust collection bags', seller: 'Home Store', status: 'delivered' })])
  assert.deepEqual((await ledger(u)).map((o) => [o.day, o.status]), [['2026-10-01', 'placed'], ['2026-11-20', 'delivered']])
  assert.equal((await ledger(u)).length, 2)
  // Another seller's is another order.
  await fromMail(u, [seen({ item: 'Dust collection bags', seller: 'Corner Shop' })])
  assert.equal((await ledger(u)).length, 3)
})

test('"my usual" counts an item once however its name was cut off', opts, async () => {
  const u = await someone()
  await fromMail(u, [seen({ item: 'Dust collection bags', seller: 'Home Store', date: '2026-10-01' })])
  await fromMail(u, [seen({ item: 'Dust collection bags...', seller: 'Home Store', date: '2026-11-20' })])
  const found = await usuals(u)
  assert.deepEqual(found.map((x) => [x.item, x.times]), [['Dust collection bags', 2]])
})

test('duplicates already in the ledger are merged into the oldest, furthest on and filled in, and a second run changes nothing', opts, async () => {
  const u = await someone()
  const other = await someone()
  const at = (day: string) => `${day}T12:00:00Z`
  const add = (userId: string, o: Record<string, unknown>) => q(`INSERT INTO orders (id, user_id, item, seller, status, ordered_at, reference, total, source, task_id, approval_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [userId, o.item, o.seller ?? null, o.status ?? 'placed', o.at, o.reference ?? null, o.total ?? null, o.source ?? 'mail', o.task ?? null, o.approval ?? null])
  // One order read three times: with its day, then twice with none (their insert moments), one delivered, one cut off.
  await add(u, { item: 'Dust collection bags', seller: 'Home Store', at: at('2026-11-20') })
  await add(u, { item: 'Dust collection bags...', seller: 'Home Store', status: 'delivered', at: '2026-12-01T08:13:41.123Z', reference: 'HS-9' })
  await add(u, { item: 'dust collection bags', seller: 'home store', at: '2026-12-02T09:01:02.456Z', total: '£12' })
  // The same item on another given day is another order; so is another seller's.
  await add(u, { item: 'Dust collection bags', seller: 'Home Store', at: at('2026-10-01') })
  await add(u, { item: 'Dust collection bags', seller: 'Corner Shop', at: at('2026-11-20') })
  // An order Impulse placed is kept, taking in the mail rows about it; two it placed stay two, and mail with no day
  // is about the newest.
  await add(u, { item: 'Cream wafers 52 g pack', seller: 'Snack Shop', at: '2026-11-25T10:00:00.000Z', source: 'task', approval: null })
  await add(u, { item: 'Cream wafers 52 g pack', seller: 'Snack Shop', at: '2026-11-26T10:00:00.000Z', source: 'task' })
  await add(u, { item: 'Cream wafers 52 g pack...', seller: 'Snack Shop', status: 'delivered', at: '2026-12-03T07:00:00.000Z' })
  // Someone else's rows are never touched.
  await add(other, { item: 'Dust collection bags', seller: 'Home Store', at: '2026-12-01T08:13:41.123Z' })
  await add(other, { item: 'Dust collection bags', seller: 'Home Store', at: '2026-12-02T08:13:41.123Z' })

  assert.deepEqual(await mergeDuplicates(u, { dryRun: true }), { merged: 3, kept: 5 }, 'a dry run says what it would do')
  assert.equal((await ledger(u)).length, 8, 'and changes nothing')
  assert.deepEqual(await mergeDuplicates(u), { merged: 3, kept: 5 })
  const rows = await ledger(u)
  assert.deepEqual(rows.map((o) => [o.day, o.item, o.seller, o.status, o.reference, o.total, o.source]), [
    ['2026-10-01', 'Dust collection bags', 'Home Store', 'placed', null, null, 'mail'],
    ['2026-11-20', 'Dust collection bags', 'Corner Shop', 'placed', null, null, 'mail'],
    ['2026-11-20', 'Dust collection bags', 'Home Store', 'delivered', 'HS-9', '£12', 'mail'],
    ['2026-11-25', 'Cream wafers 52 g pack', 'Snack Shop', 'placed', null, null, 'task'],
    ['2026-11-26', 'Cream wafers 52 g pack', 'Snack Shop', 'delivered', null, null, 'task'],
  ])
  assert.deepEqual(await mergeDuplicates(u), { merged: 0, kept: 5 }, 'safe to run again')
  assert.equal((await ledger(other)).length, 2)
})

test('two order numbers are two orders: an item match never joins rows holding different numbers', opts, async () => {
  const u = await someone()
  const groceries = seen({ item: 'Grocery order from Fresh Mart', seller: 'Fresh Mart' })
  assert.equal(await fromMail(u, [{ ...groceries, reference: 'FM-1' }]), 1)
  assert.equal(await fromMail(u, [{ ...groceries, reference: 'FM-2' }]), 1, 'another number, another order')
  assert.equal(await fromMail(u, [{ ...groceries, reference: 'FM-2', status: 'delivered' }]), 1, 'the same number twice is one order')
  assert.deepEqual((await ledger(u)).map((o) => [o.reference, o.status]).sort(), [['FM-1', 'placed'], ['FM-2', 'delivered']])
  // A mail with no number still joins one that has a number, and one with a number fills in a row that had none.
  assert.equal(await fromMail(u, [groceries]), 0)
  await fromMail(u, [seen({ item: 'Weekly vegetable box', seller: 'Fresh Mart' })])
  await fromMail(u, [seen({ item: 'Weekly vegetable box', seller: 'Fresh Mart', reference: 'FM-3' })])
  assert.deepEqual((await ledger(u)).filter((o) => o.item === 'Weekly vegetable box').map((o) => o.reference), ['FM-3'])
  // The same day with two numbers is two orders too.
  await fromMail(u, [seen({ item: 'Weekly vegetable box', seller: 'Fresh Mart', date: '2026-11-02', reference: 'FM-4' })])
  await fromMail(u, [seen({ item: 'Weekly vegetable box', seller: 'Fresh Mart', date: '2026-11-02', reference: 'FM-5' })])
  assert.equal((await ledger(u)).filter((o) => o.item === 'Weekly vegetable box').length, 3)
})

test('merging never joins two rows holding different order numbers, but still takes in rows without one', opts, async () => {
  const u = await someone()
  const add = (o: Record<string, unknown>) => q(`INSERT INTO orders (id, user_id, item, seller, status, ordered_at, reference, source) VALUES (gen_random_uuid(), $1, $2, 'Fresh Mart', $3, $4, $5, 'mail')`, [u, o.item, o.status ?? 'placed', o.at, o.reference ?? null])
  // Three grocery orders read with no day, each with its own number, then one more mail with no number, which is
  // about the newest.
  await add({ item: 'Grocery order', at: '2026-12-01T08:00:00.001Z', reference: 'FM-1' })
  await add({ item: 'Grocery order', at: '2026-12-01T08:00:00.002Z', reference: 'FM-2' })
  await add({ item: 'Grocery order', at: '2026-12-01T08:00:00.003Z', reference: 'FM-3' })
  await add({ item: 'Grocery order', at: '2026-12-01T08:00:00.004Z', status: 'delivered' })
  // The same day with two numbers.
  await add({ item: 'Weekly vegetable box', at: '2026-11-02T12:00:00.000Z', reference: 'FM-4' })
  await add({ item: 'Weekly vegetable box', at: '2026-11-02T12:00:00.000Z', reference: 'FM-5' })
  assert.deepEqual(await mergeDuplicates(u), { merged: 1, kept: 5 })
  assert.deepEqual((await ledger(u)).map((o) => [o.item, o.reference, o.status]).sort(), [
    ['Grocery order', 'FM-1', 'placed'], ['Grocery order', 'FM-2', 'placed'], ['Grocery order', 'FM-3', 'delivered'],
    ['Weekly vegetable box', 'FM-4', 'placed'], ['Weekly vegetable box', 'FM-5', 'placed'],
  ])
  assert.deepEqual(await mergeDuplicates(u), { merged: 0, kept: 5 })
})

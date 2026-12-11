// The owner's dashboard numbers, checked against a small seeded history.
import './helpers/testdb.ts'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { wipe } from './helpers/testdb.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { isAdmin, maskPhone, metrics, people, person } from '../src/web/admin.ts'

const opts = { skip: process.env.TEST_DATABASE_URL ? false : 'set TEST_DATABASE_URL' }
before(async () => { if (process.env.TEST_DATABASE_URL) await wipe() })
after(async () => { await closeDb() })

test('only listed phone numbers are admins', () => {
  const before = process.env.IMPULSE_ADMIN_PHONES
  process.env.IMPULSE_ADMIN_PHONES = '+1 202 555 0100, +12025550101'
  assert.equal(isAdmin('+12025550100'), true)
  assert.equal(isAdmin('+12025550199'), false)
  process.env.IMPULSE_ADMIN_PHONES = ''
  assert.equal(isAdmin('+12025550100'), false, 'nobody is an admin until the list is set')
  if (before === undefined) delete process.env.IMPULSE_ADMIN_PHONES
  else process.env.IMPULSE_ADMIN_PHONES = before
})

test('active means wrote a message; adoption, churn, the funnel and retention follow from that', opts, async () => {
  const now = new Date('2026-12-15T12:00:00Z')
  const mk = async (i: number, status: string, joinedDaysAgo: number, profile = true) => {
    const u = await users.create(`+1202555020${i}`, { country: 'US', timeZone: 'UTC', status, agentEmail: `adm${i}@mail.impulse.you` })
    await q(`UPDATE users SET created_at = $2, name = $3, email = $4 WHERE id = $1`, [u.id, new Date(now.getTime() - joinedDaysAgo * 86400_000), profile ? 'P' : null, profile ? `p${i}@example.com` : null])
    return u.id
  }
  const said = (id: string, daysAgo: number) => q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'text', 'x', $2)`, [id, new Date(now.getTime() - daysAgo * 86400_000 - 3600_000)])
  const a = await mk(1, 'active', 50) // active before and now
  const b = await mk(2, 'active', 50) // active before, gone now: churned
  const c = await mk(3, 'active', 3) // new, active today
  await mk(4, 'active', 3) // let in, signed in, never wrote: not active
  await mk(5, 'waitlist', 2, false)
  for (const d of [45, 40, 5, 0]) await said(a, d)
  for (const d of [44, 35]) await said(b, d)
  for (const d of [2, 0]) await said(c, d)
  await q(`INSERT INTO tasks (id, user_id, title, status, created_at) VALUES (gen_random_uuid(), $1, 't', 'done', $2), (gen_random_uuid(), $1, 't2', 'failed', $2)`, [a, new Date(now.getTime() - 86400_000)])
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd, created_at) VALUES (gen_random_uuid(), $1, 'm', 'main:reply', 1, 1, 0, 0, 1.5, $2)`, [a, new Date(now.getTime() - 86400_000)])
  const m = await metrics(30, now)
  assert.deepEqual(m.people, { total: 5, admitted: 4, waitlist: 1, deleted: 0, newThisWeek: 3 })
  assert.deepEqual([m.active.day, m.active.week, m.active.month], [2, 2, 2], 'a and c wrote; the one who only signed in is not active')
  assert.equal(m.adoption.rate, 75, 'three of the four let in have written')
  assert.deepEqual(m.churn, { rate: 50, activeBefore: 2, lost: 1 })
  assert.deepEqual(m.funnel.map((s) => s.people), [5, 4, 3, 1, 1])
  assert.equal(m.profileFinished, 80)
  assert.deepEqual(m.tasks, { started: 2, done: 1, failed: 1, open: 0, successRate: 50 })
  assert.equal(m.spend.usd, 1.5)
  assert.equal(m.daily.length, 30)
  assert.equal(m.daily.at(-1)!.active, 2)
  // Connected accounts, by type, among people with access.
  await q(`INSERT INTO connectors (id, user_id, provider, sealed) VALUES (gen_random_uuid(), $1, 'google', '\\x00'), (gen_random_uuid(), $1, 'slack', '\\x00'), (gen_random_uuid(), $2, 'google', '\\x00')`, [a, c])
  const m2 = await metrics(30, now)
  assert.deepEqual(m2.connectors, [{ provider: 'google', people: 2, share: 50 }, { provider: 'slack', people: 1, share: 25 }])
  assert.equal(m2.funnel[1]!.step, 'Given access')
  // One person at a time: figures only, with the phone number masked.
  assert.equal(maskPhone('+12025550201'), '+12 ••••• 201')
  const list = await people('', now)
  assert.equal(list.length, 5)
  assert.ok([a, c].includes(list[0]!.id) && [a, c].includes(list[1]!.id), 'the two who wrote today come first')
  assert.ok(list.every((p) => p.phone.includes('•••••')), 'no full phone numbers in the list')
  const one = (await person(a, 30, now))!
  assert.deepEqual([one.totals.sent, one.totals.activeDays, one.totals.tasks, one.totals.tasksDone, one.totals.usd], [4, 4, 2, 1, 1.5])
  assert.deepEqual(one.connectors.map((x) => x.provider).sort(), ['google', 'slack'])
  assert.equal(one.daily.length, 30)
  assert.equal(await person('nobody', 30, now), undefined)
  assert.ok(!JSON.stringify(one).includes('+12025550201'), 'the detail carries no full phone number')
  // Installed the app: counted once per person, as a share of those given access, and how many in the period.
  assert.deepEqual(m.installedApp, { people: 0, share: 0, inPeriod: 0 })
  await q(`UPDATE users SET app_installed_at = $2 WHERE id = $1`, [a, new Date(now.getTime() - 40 * 86400_000)])
  await q(`UPDATE users SET app_installed_at = $2 WHERE id = $1`, [c, new Date(now.getTime() - 2 * 86400_000)])
  assert.deepEqual((await metrics(30, now)).installedApp, { people: 2, share: 50, inPeriod: 1 })
  assert.equal((await person(c, 30, now))!.installedApp, new Date(now.getTime() - 2 * 86400_000).toISOString())
  assert.equal((await person(b, 30, now))!.installedApp, null)
  const recent = m.cohorts.find((x) => x.size === 3)!
  assert.equal(recent.weeks[0], 33.3, 'of the three who joined that week, one wrote in it')
})

test('the people who run Impulse have no daily allowance; everyone else still does', opts, async () => {
  const { usage, dailyAllowanceUsd, dailyStopUsd } = await import('../src/agent/usage.ts')
  const before = process.env.IMPULSE_ADMIN_PHONES
  process.env.IMPULSE_ADMIN_PHONES = '+91 98000 00999'
  try {
    const owner = await users.create('+919800000999', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'own99@mail.impulse.you' })
    const other = await users.create('+919800000998', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'oth98@mail.impulse.you' })
    for (const u of [owner, other]) await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd, created_at) VALUES (gen_random_uuid(), $1, 'm', 'main:reply', 1, 1, 0, 0, $2, now())`, [u.id, dailyAllowanceUsd() + 1])
    const [a, b] = [await usage(owner), await usage(other)]
    assert.deepEqual([a.over, a.percent], [false, 0])
    assert.deepEqual([b.over, b.stopped, b.percent], [true, false, Math.floor(((dailyAllowanceUsd() + 1) / dailyStopUsd()) * 100)])
    // Past the stop too: the people who run Impulse are never stopped, everyone else is.
    for (const u of [owner, other]) await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd, created_at) VALUES (gen_random_uuid(), $1, 'm', 'main:reply', 1, 1, 0, 0, $2, now())`, [u.id, dailyStopUsd()])
    const [c, d] = [await usage(owner), await usage(other)]
    assert.deepEqual([c.over, c.stopped, c.percent], [false, false, 0])
    assert.deepEqual([d.over, d.stopped, d.percent], [true, true, 100])
    assert.equal(isAdmin('+919800000999'), true)
  } finally {
    if (before === undefined) delete process.env.IMPULSE_ADMIN_PHONES
    else process.env.IMPULSE_ADMIN_PHONES = before
  }
})

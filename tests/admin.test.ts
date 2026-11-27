// The owner's dashboard numbers, checked against a small seeded history.
import './helpers/testdb.ts'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { wipe } from './helpers/testdb.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { isAdmin, metrics } from '../src/web/admin.ts'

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
  const recent = m.cohorts.find((x) => x.size === 3)!
  assert.equal(recent.weeks[0], 33.3, 'of the three who joined that week, one wrote in it')
})

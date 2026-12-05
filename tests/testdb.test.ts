// tests/helpers/testdb.ts: wipe() empties the database between tests even while work of the test before is still
// running. A loaded run used to fail at random with a deadlock (40P01) in wipe's TRUNCATE: it takes the lock of each
// table in turn, and a transaction left open by the last test held one table and then asked for another that the
// TRUNCATE already held.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { closeDb, q, tx } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
after(async () => {
  if (hasDb) await closeDb()
})
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The tables in the order wipe takes them, and a person whose row must be gone once it is done. */
async function setUp() {
  await wipe()
  const tables = (await q<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`)).map((r) => `"${r.t}"`)
  await users.create('+12025550199', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'wipe-test@mail.impulse.you' })
  // Held by the open transaction: the table taken last. Asked for by it afterwards: every other one.
  return { held: tables.at(-1)!, others: tables.slice(0, -1).join(', ') }
}
const empty = async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM users`))[0]!.n === 0

test('wipe waits for a transaction of the app still under way, then empties the database', opts, async () => {
  const { held, others } = await setUp()
  let wiped = false
  const open = tx(async (c) => {
    await c.query(`LOCK TABLE ${held} IN ROW EXCLUSIVE MODE`)
    await pause(300)
    assert.equal(wiped, false, 'nothing emptied under a transaction still running')
    await c.query(`LOCK TABLE ${others} IN ACCESS SHARE MODE`)
  })
  await pause(50)
  await Promise.all([wipe().then(() => void (wiped = true)), open])
  assert.ok(await empty())
})

test('wipe gives way to a transaction outside the app, and empties the database once it is done', opts, async () => {
  const { held, others } = await setUp()
  // A connection of its own, as a stand-in for a side connection a test or a pass opened.
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await c.connect()
  try {
    await c.query('BEGIN')
    await c.query(`LOCK TABLE ${held} IN ROW EXCLUSIVE MODE`)
    const wiping = wipe()
    // By now the TRUNCATE holds the tables before the held one and waits for it.
    await pause(300)
    await c.query(`LOCK TABLE ${others} IN ACCESS SHARE MODE`)
    await c.query('COMMIT')
    await wiping
  } finally {
    await c.end()
  }
  assert.ok(await empty())
})

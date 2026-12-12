// The run's databases (tests/helpers/global-setup.ts): one migrated database per run and a copy per test process,
// all dropped when the run ends. Each DROP DATABASE waits for a checkpoint, and with other runs loading the same
// server a checkpoint took about 10 s: dropped one after another, some 200 copies kept `npm test` waiting for half
// an hour after its last test, which looked like a runner that never exits. Drops waiting at the same moment are
// all served by one checkpoint, so the copies go side by side, and the migrated databases after them.
import { hasDb } from './helpers/testdb.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { dropRunDatabases, DROPS_AT_ONCE, dropOrder } from './helpers/global-setup.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }

test('the copies are dropped side by side, a bounded number at once, and the migrated database only after them', async () => {
  const base = 'impulse_test'
  const names = [`${base}__run7`, ...Array.from({ length: 40 }, (_, i) => `${base}__run7_${100 + i}`), `${base}__run8`, `${base}__run8_5`]
  const order = dropOrder(names)
  assert.deepEqual(order.templates.sort(), [`${base}__run7`, `${base}__run8`])
  assert.equal(order.copies.length, 41)
  let inFlight = 0
  let most = 0
  const done: string[] = []
  await dropRunDatabases(names, async (name) => {
    inFlight++
    most = Math.max(most, inFlight)
    if (/__run\d+$/.test(name)) assert.equal(done.filter((d) => /_\d+$/.test(d.replace(/__run\d+/, ''))).length, 41, `${name} waits for every copy`)
    await new Promise((r) => setTimeout(r, 5))
    inFlight--
    done.push(name)
  })
  assert.equal(done.length, names.length)
  assert.equal(most, DROPS_AT_ONCE, 'as many at once as allowed, never more')
})

test('a database a test made beside its copy is the run\'s too, and goes with the copies', () => {
  // tests/scenario-db.test.ts makes its own, named after its copy with _scn_ and a word. A run that was killed
  // left them behind for good, since no sweep knew the names.
  const base = 'impulse_test'
  const order = dropOrder([`${base}__run7`, `${base}__run7_100`, `${base}__run7_100_scn_new`, `${base}__run7_100_scn_Fix-It`, `${base}_scenarios`, `${base}_scn_new`, `${base}__run7_100_other`])
  assert.deepEqual(order.copies.sort(), [`${base}__run7_100`, `${base}__run7_100_scn_Fix-It`, `${base}__run7_100_scn_new`])
  assert.deepEqual(order.templates, [`${base}__run7`])
})

test('the databases a run that is gone left behind are dropped, and nothing else', opts, async () => {
  const { base, dropStale } = await import('./helpers/global-setup.ts')
  const url = new URL(process.env.TEST_DATABASE_URL!)
  // A process id that is not running.
  let dead = 4_000_000
  for (;; dead++) {
    try {
      process.kill(dead, 0)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') break
    }
  }
  const c = new pg.Client({ connectionString: url.toString() })
  await c.connect()
  try {
    const left = [`${base}__run${dead}`, `${base}__run${dead}_1`, `${base}__run${dead}_2`, `${base}__run${dead}_3`]
    for (const name of left) await c.query(`CREATE DATABASE "${name}" TEMPLATE template0`)
    await dropStale()
    const after = (await c.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE $1`, [`${base}__run%`])).rows.map((r) => r.datname)
    assert.deepEqual(after.filter((n) => left.includes(n)), [], 'the gone run’s are dropped')
    // This run is still going: the copy this test process works on is kept.
    assert.ok(after.includes(decodeURIComponent(url.pathname.slice(1))), 'a run still going keeps its own')
  } finally {
    await c.end()
  }
})

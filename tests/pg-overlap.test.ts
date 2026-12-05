// A connection the app keeps for itself (the passes' locks, the leader's lock, the listening one) is a single
// pg.Client: a second query sent on it while one is running is queued by the driver with a deprecation warning,
// and will be refused by pg 9. Each of them takes its queries one at a time. The warning is said once per process,
// so this file exercises them all, at once, in a process of its own.
import { hasDb } from './helpers/testdb.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { closeDb } from '../src/db/pool.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
// The driver warns once a process, so each test also counts, at the driver, every query sent on a client that has
// one still waiting to be sent: what the warning is about.
const warnings: string[] = []
const heard = (w: Error) => void warnings.push(w.message)
process.on('warning', heard)
let overlaps: string[] = []
const send = pg.Client.prototype.query as (...a: unknown[]) => unknown
pg.Client.prototype.query = function (this: { _queryQueue?: unknown[]; pipeline?: boolean }, ...a: unknown[]) {
  if (this._queryQueue?.length && !this.pipeline) overlaps.push(String(typeof a[0] === 'string' ? a[0] : (a[0] as { text?: string })?.text).slice(0, 60))
  return send.apply(this, a)
} as typeof pg.Client.prototype.query
after(async () => {
  pg.Client.prototype.query = send as typeof pg.Client.prototype.query
  process.off('warning', heard)
  if (hasDb) await closeDb()
})

/** Queries sent over another on one client since the last call, and any warning the driver gave. */
const overlapping = () => {
  const out = [...overlaps, ...warnings.filter((m) => /already executing a query/.test(m))]
  overlaps = []
  warnings.length = 0
  return out
}
const tick = () => new Promise((r) => setImmediate(r))

test('passes started in the same moment take their locks one at a time on the passes\' connection', opts, async () => {
  const { closePassLocks, runPass } = await import('../src/passes.ts')
  try {
    // As runDue starts every due pass at once.
    const ran = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((n) => runPass(`overlap-${n}`, async () => {})))
    assert.deepEqual(ran, [true, true, true, true, true])
    // And passes that end in the same moment let their locks go together.
    await Promise.all(['a', 'b', 'c'].map((n) => runPass(`overlap-${n}`, () => tick())))
    await tick()
    assert.deepEqual(overlapping(), [])
  } finally {
    await closePassLocks()
  }
})

test('channels taken and let go together on the listening connection go one at a time', opts, async () => {
  const { createListener } = await import('../src/db/listen.ts')
  const l = createListener()
  try {
    const offs = ['overlap_a', 'overlap_b', 'overlap_c'].map((c) => l.subscribe(c, () => {}))
    await l.ready()
    const more = ['overlap_d', 'overlap_e'].map((c) => l.subscribe(c, () => {}))
    await l.ready()
    // Let go together while one channel stays, so each is an UNLISTEN on the open connection.
    await Promise.all([...offs, ...more.slice(1)].map((off) => off()))
    await tick()
    assert.deepEqual(overlapping(), [])
  } finally {
    await l.close()
  }
})

test('asking whether this copy leads, several times at once, sends one query at a time', opts, async () => {
  const { leading, stopLeading } = await import('../src/leader.ts')
  try {
    assert.equal(await leading(), true)
    assert.deepEqual(await Promise.all([leading(), leading(), leading()]), [true, true, true])
    await tick()
    assert.deepEqual(overlapping(), [])
  } finally {
    await stopLeading()
  }
})

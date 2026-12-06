// Bulk work (Impulse's own catching up: syncs of pushed mail, daily reads, habits) may hold only a share of a copy's
// workers, so what a person waits on always finds a worker free, even while every bulk job waits on a model; and
// bulk work never counts as load that adds copies (worker.ts workLoop, autoscaler.ts).
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { BULK, jobs } from '../src/db/repo.ts'
import { bulkSlots, onJob, runningJobs, runningForScale, stopWorker, workLoop } from '../src/worker.ts'
import { leaving } from '../src/replica.ts'
import '../src/routes.ts'
import { ticks } from '../src/ticks.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(f: () => boolean, what: string, ms = 5000) {
  const t0 = Date.now()
  while (!f()) {
    if (Date.now() - t0 > ms) assert.fail(`waited ${ms} ms for ${what}`)
    await sleep(10)
  }
}

const periodic = ticks.splice(0)
let bulkNow = 0
let bulkMost = 0
const replied: string[] = []
let release: () => void = () => {}
const held = new Promise<void>((r) => (release = r))
let loop: Promise<void> | undefined
before(async () => {
  if (!hasDb) return
  await wipe()
  process.env.IMPULSE_INITIATIVE = '0'
  process.env.IMPULSE_CLAIM_POLL_MS = '50'
  // A bulk job that waits, as a sync waits on its model call.
  onJob('bulk_test', async () => {
    bulkNow++
    bulkMost = Math.max(bulkMost, bulkNow)
    await held
    bulkNow--
  })
  onJob('reply_test', async (job) => void replied.push(job.id))
  loop = workLoop(4)
})
after(async () => {
  release()
  stopWorker()
  await loop
  ticks.push(...periodic)
  leaving.now = false
  delete process.env.IMPULSE_CLAIM_POLL_MS
  if (hasDb) await closeDb()
})

test('the share of workers bulk work may hold: three quarters, at least one, and always one left', () => {
  assert.equal(bulkSlots(4), 3)
  assert.equal(bulkSlots(64), 48)
  assert.equal(bulkSlots(2), 1)
  assert.equal(bulkSlots(1), 1, 'a copy of one worker still runs bulk work, or it would never run')
  process.env.IMPULSE_BULK_SHARE = '0.5'
  try {
    assert.equal(bulkSlots(8), 4)
  } finally {
    delete process.env.IMPULSE_BULK_SHARE
  }
})

test('a wave of bulk work holds only its share of the workers, and a reply runs at once beside it', opts, async () => {
  for (let i = 0; i < 8; i++) await jobs.add('bulk_test', null, { i }, new Date(Date.now() - 1000), BULK)
  await until(() => bulkNow === 3, 'three bulk jobs to run')
  await sleep(300)
  assert.equal(bulkMost, 3, 'never more than three of four workers, with five more waiting')
  // None of it counts as load that adds copies.
  assert.equal(runningJobs(), 3)
  assert.equal(runningForScale(), 0)
  // A reply that comes now finds the fourth worker free, while every bulk job still waits on its model.
  const reply = await jobs.add('reply_test', null, {}, new Date())
  await until(() => replied.includes(reply), 'the reply to run', 3000)
  assert.equal(bulkNow, 3, 'it did not wait for bulk work to end')
  release()
  await until(() => bulkNow === 0 && bulkMost === 3, 'the bulk work to drain, three at a time')
})

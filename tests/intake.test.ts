// A message that reaches a webhook is stored as a job before the provider is told it arrived, so a copy that
// stops right after answering (a deploy, a scale change, a crash) never loses it: another copy runs the job.
// The same message delivered twice makes one job, and the messages of one chat are handled in the order they came.
import { hasDb, wipe } from './helpers/testdb.ts'
import { blocked, reply, standIn } from './helpers/offline.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { handle } from '../src/server.ts'
import { closeDb, db, q } from '../src/db/pool.ts'
import { events, identities, jobs, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { inline, runInbound, settleInline } from '../src/gateway/intake.ts'
import { runJob } from '../src/worker.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const was = { secret: config.whatsapp.appSecret }
let server: Server
let base = ''
let wa: FakeChannel & { media?: (ref: string) => Promise<{ data: Uint8Array; mime: string }> }
before(async () => {
  config.whatsapp.appSecret = 'intake-test-secret'
  // As the server's start does: the inbound job's handler and the worker are loaded before the first webhook.
  await import('../src/gateway/wire.ts')
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  wa = new FakeChannel('whatsapp')
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  inline.on = true
  // What the last test's webhooks set running here finishes before its rows are wiped.
  await settleInline()
  if (hasDb) await wipe()
})
after(async () => {
  await settleInline()
  server.close()
  config.whatsapp.appSecret = was.secret
  setChannels(undefined)
  if (hasDb) await closeDb()
  assert.deepEqual(blocked, [], 'nothing tried to reach a real provider')
})

const FROM = '16505557001'
const waBody = (messages: unknown[]) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'pn1' }, contacts: [{ profile: { name: 'Mira' }, wa_id: FROM }], messages } }] }] })
const text = (id: string, body: string) => ({ from: FROM, id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body } })
const voice = (id: string) => ({ from: FROM, id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'audio', audio: { id: `media-${id}`, mime_type: 'audio/ogg; codecs=opus', voice: true } })
const post = async (body: string) => {
  const r = await fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', body, headers: { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', config.whatsapp.appSecret!).update(body).digest('hex'), 'x-real-ip': '198.51.100.7' } })
  await r.text()
  return r.status
}
const person = async () => {
  const u = await users.create(`+${FROM}`, { status: 'active', agentEmail: `intake${Math.random().toString(36).slice(2, 8)}@mail.impulse.you` })
  await identities.upsert(u.id, 'whatsapp', `+${FROM}`)
  return u
}
const stored = (id: string) => q<{ body: string }>(`SELECT body FROM messages WHERE provider_id = $1`, [id])
const inbound = () => q<{ id: string; locked: boolean; done: boolean }>(`SELECT id, locked_at IS NOT NULL AS locked, done_at IS NOT NULL AS done FROM jobs WHERE kind = 'inbound'`)
const until = async (f: () => Promise<boolean>, what: string) => {
  for (let i = 0; i < 200; i++) {
    if (await f()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  assert.fail(`waited for ${what}`)
}

test('the webhook is answered only once its message is stored as a job', opts, async () => {
  await person()
  // The jobs table is held by another session: the message cannot be stored, so it must not be answered yet.
  const hold = await db().connect()
  await hold.query('BEGIN')
  await hold.query('LOCK TABLE jobs IN ACCESS EXCLUSIVE MODE')
  let answered = false
  const posted = post(waBody([text('wamid.S1', 'book a table for two')])).then((s) => ((answered = true), s))
  try {
    await new Promise((r) => setTimeout(r, 400))
    assert.equal(answered, false, 'no answer while the message is not yet stored')
  } finally {
    await hold.query('COMMIT')
    hold.release()
  }
  assert.equal(await posted, 200)
  assert.equal((await inbound()).length, 1, 'and when it comes, the job is there')
})

test('a copy that stops right after answering does not lose the message: another copy runs its job', opts, async () => {
  const u = await person()
  // This copy answers, then stops before it does anything more (its in-process run never happens).
  inline.on = false
  assert.equal(await post(waBody([text('wamid.D1', 'order my usual coffee')])), 200)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal((await stored('wamid.D1')).length, 0, 'nothing was handled by the copy that stopped')
  const [job] = await inbound()
  assert.ok(job && !job.done)
  // Two minutes on, its heartbeat is stale, and a worker on another copy takes it.
  await q(`UPDATE jobs SET heartbeat_at = now() - interval '10 minutes' WHERE id = $1`, [job.id])
  const taken = await jobs.claim('copy-b')
  assert.equal(taken?.id, job.id)
  await runJob(taken!)
  assert.equal((await stored('wamid.D1'))[0]?.body, 'order my usual coffee')
  assert.deepEqual((await events.pending(u.id)).map((e) => (e.payload as { text: string }).text), ['order my usual coffee'])
  assert.equal((await inbound())[0]!.done, true)
})

test('a message delivered several times makes one job, and is handled once', opts, async () => {
  const u = await person()
  const body = waBody([text('wamid.R1', 'what is on tomorrow?')])
  const statuses = await Promise.all([post(body), post(body), post(body)])
  assert.deepEqual(statuses, [200, 200, 200])
  assert.equal((await inbound()).length, 1)
  await until(async () => (await stored('wamid.R1')).length === 1, 'the message')
  await settleInline()
  assert.equal((await stored('wamid.R1')).length, 1)
  assert.equal((await events.pending(u.id)).length, 1)
})

test("a chat's messages are handled in the order they came, even when the first takes longer", opts, async () => {
  const u = await person()
  // The voice note's sound is slow to fetch; the text right after it is not.
  wa.media = async () => (await new Promise((r) => setTimeout(r, 300)), { data: new Uint8Array([1, 2, 3]), mime: 'audio/ogg' })
  const stop = standIn('api.openai.com', () => reply({ text: 'can you book the dentist' }))
  assert.equal(await post(waBody([voice('wamid.O1')])), 200)
  assert.equal(await post(waBody([text('wamid.O2', 'and that is all')])), 200)
  await until(async () => (await stored('wamid.O2')).length === 1, 'the text')
  await settleInline()
  const order = await q<{ provider_id: string }>(`SELECT provider_id FROM messages WHERE user_id = $1 ORDER BY created_at, id`, [u.id])
  assert.deepEqual(order.map((m) => m.provider_id), ['wamid.O1', 'wamid.O2'])
  assert.deepEqual((await events.pending(u.id)).map((e) => (e.payload as { providerId: string }).providerId), ['wamid.O1', 'wamid.O2'])
  stop()
})

test('a later message of a chat waits while an earlier one is being handled, and not behind one that can never run', opts, async () => {
  const first = await jobs.add('inbound', 'in:whatsapp:+1', { type: 'event', seq: 1 })
  const second = await jobs.add('inbound', 'in:whatsapp:+1', { type: 'event', seq: 2 })
  const other = await jobs.add('inbound', 'in:whatsapp:+2', { type: 'event', seq: 3 })
  const a = await jobs.claim('copy-a')
  assert.equal(a?.id, first)
  assert.equal((await jobs.claim('copy-b'))?.id, other, "another chat's message is not held up")
  assert.equal(await jobs.claim('copy-b'), undefined, 'the second waits for the first')
  await jobs.done(first, a!.holder)
  assert.equal((await jobs.claim('copy-b'))?.id, second)
  // A first message whose tries are spent, its worker gone, holds nothing up.
  const dead = await jobs.add('inbound', 'in:whatsapp:+3', { type: 'event', seq: 4 })
  const next = await jobs.add('inbound', 'in:whatsapp:+3', { type: 'event', seq: 5 })
  await q(`UPDATE jobs SET attempts = 5, locked_at = now() - interval '10 minutes', heartbeat_at = now() - interval '10 minutes', locked_by = 'gone' WHERE id = $1`, [dead])
  assert.equal((await jobs.claim('copy-b'))?.id, next)
})

test('a message that cannot be handled in its five tries is closed, and the owner is told', opts, async () => {
  const id = await jobs.add('inbound', 'in:whatsapp:+4', { type: 'event', event: null, seq: 1 })
  await q(`UPDATE jobs SET attempts = 4 WHERE id = $1`, [id])
  const said: string[] = []
  const was = console.error
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '))
  try {
    await runJob((await jobs.claim('copy-a'))!)
  } finally {
    console.error = was
  }
  assert.equal((await q<{ done: boolean }>(`SELECT done_at IS NOT NULL AS done FROM jobs WHERE id = $1`, [id]))[0]!.done, true)
  assert.ok(said.some((l) => l.includes(`inbound job ${id} gave up`)), said.join('\n'))
  assert.ok(said.some((l) => l.startsWith('[alert]') && l.includes('incoming message could not be handled')), 'the owner is told')
})

/** Runs a message's job once, then runs it again as a second try would after the first stopped before closing it. */
async function twice(id: string, between: () => Promise<unknown> = async () => {}) {
  inline.on = false
  assert.equal(await post(waBody([text(id, 'send me the receipt')])), 200)
  const [job] = await inbound()
  await q(`UPDATE jobs SET locked_at = NULL, locked_by = NULL, attempts = 0 WHERE id = $1`, [job!.id])
  // The first try does all its work, and its copy stops before it can mark the job done.
  await runInbound((await jobs.claim('copy-a'))!)
  await between()
  await q(`UPDATE jobs SET heartbeat_at = now() - interval '10 minutes' WHERE id = $1`, [job!.id])
  const again = (await jobs.claim('copy-b'))!
  assert.equal(again.attempts, 2)
  await runJob(again)
}

test('a second try of a message the first try fully handled keeps nothing twice and tells the agent once', opts, async () => {
  const u = await person()
  await twice('wamid.T1')
  assert.equal((await stored('wamid.T1')).length, 1)
  assert.equal((await events.pending(u.id)).length, 1)
})

test('a second try of a message the first kept but stopped before telling the agent tells it once, keeping no second copy', opts, async () => {
  const u = await person()
  await twice('wamid.T2', () => q(`DELETE FROM events WHERE user_id = $1`, [u.id]))
  assert.equal((await stored('wamid.T2')).length, 1)
  assert.deepEqual((await events.pending(u.id)).map((e) => (e.payload as { providerId: string }).providerId), ['wamid.T2'])
})

test('a copy that stops mid-webhook, before the message is stored, answers nothing and keeps nothing; the resend is taken', opts, async () => {
  const u = await person()
  const body = waBody([text('wamid.M1', 'is my parcel here?')])
  // The store fails part way (the copy stops, the database goes): the transaction leaves nothing behind.
  await q(`ALTER TABLE jobs ADD CONSTRAINT intake_test_stop CHECK (kind <> 'inbound') NOT VALID`)
  try {
    assert.equal(await post(body), 500, 'not told it arrived, so the provider sends it again')
  } finally {
    await q(`ALTER TABLE jobs DROP CONSTRAINT intake_test_stop`)
  }
  assert.equal((await q(`SELECT 1 FROM seen_events WHERE id = 'whatsapp:wamid.M1'`)).length, 0, 'not marked seen, so the resend is not taken for a duplicate')
  assert.equal(await post(body), 200)
  await until(async () => (await stored('wamid.M1')).length === 1, 'the resent message')
  await settleInline()
  assert.equal((await events.pending(u.id)).length, 1)
})

test('a copy that stops mid-job, part way through a download, loses nothing, and keeps nothing twice if it wakes', opts, async () => {
  const u = await person()
  const stop = standIn('api.openai.com', () => reply({ text: 'call the plumber' }))
  let wake!: () => void
  const asleep = new Promise<void>((r) => (wake = r))
  let fetches = 0
  // The first copy's download of the voice note hangs (the copy has stopped); the second's comes at once.
  wa.media = async () => (++fetches === 1 && (await asleep), { data: new Uint8Array([1, 2, 3]), mime: 'audio/ogg' })
  inline.on = false
  try {
    assert.equal(await post(waBody([voice('wamid.J1')])), 200)
    const [job] = await inbound()
    await q(`UPDATE jobs SET locked_at = NULL, locked_by = NULL, attempts = 0 WHERE id = $1`, [job!.id])
    const first = runJob((await jobs.claim('copy-a'))!)
    await until(async () => fetches === 1, 'the first download to start')
    // Two minutes without a heartbeat: another copy takes the job and handles the message.
    await q(`UPDATE jobs SET heartbeat_at = now() - interval '10 minutes' WHERE id = $1`, [job!.id])
    await runJob((await jobs.claim('copy-b'))!)
    assert.equal((await stored('wamid.J1')).length, 1)
    // The first copy was only stalled, and wakes: it keeps nothing and tells the agent nothing more.
    wake()
    await first
    assert.equal((await stored('wamid.J1')).length, 1, 'kept once')
    assert.deepEqual((await events.pending(u.id)).map((e) => (e.payload as { providerId: string }).providerId), ['wamid.J1'], 'told once')
    assert.equal((await inbound())[0]!.done, true)
  } finally {
    stop()
  }
})

test('a handled message leaves nothing of itself on its job: not its words, not its chat', opts, async () => {
  await person()
  assert.equal(await post(waBody([text('wamid.P1', 'my card ends 4242')])), 200)
  await until(async () => (await stored('wamid.P1')).length === 1, 'the message')
  await settleInline()
  const [row] = await q<{ payload: unknown; user_id: string | null; done: boolean }>(`SELECT payload, user_id, done_at IS NOT NULL AS done FROM jobs WHERE kind = 'inbound'`)
  assert.deepEqual([row!.done, row!.payload, row!.user_id], [true, {}, null])
})

test("deleting an account removes the person's messages still waiting to be handled", opts, async () => {
  const { deleteAccount } = await import('../src/web/account.ts')
  const u = await person()
  inline.on = false
  assert.equal(await post(waBody([text('wamid.E1', 'here is my passport number')])), 200)
  // Someone else's waiting message stays.
  const other = await jobs.add('inbound', 'in:whatsapp:+19995550000', { type: 'event', seq: 1 })
  assert.equal((await inbound()).length, 2)
  await deleteAccount(u.id)
  assert.deepEqual((await inbound()).map((j) => j.id), [other])
})

test('the clean-up of accounts deleted before deletion erased everything removes their waiting messages too', opts, async () => {
  const { cleanupDeleted } = await import('../src/web/cleanup.ts')
  const u = await person()
  inline.on = false
  assert.equal(await post(waBody([text('wamid.E2', 'call me on this number')])), 200)
  // Deleted the old way: the row made a tombstone, everything else left.
  await q(`UPDATE users SET status = 'deleted', phone = 'deleted:' || id WHERE id = $1`, [u.id])
  // Stored files are not what this is about (and the storage stand-in here does not list).
  const bucket = config.r2.bucket
  config.r2.bucket = ''
  try {
    const { found, left } = await cleanupDeleted(true)
    assert.equal(found.rows['messages waiting to be handled'], 1, 'found and reported')
    assert.equal(left?.rows['messages waiting to be handled'], undefined)
  } finally {
    config.r2.bucket = bucket
  }
  assert.equal((await inbound()).length, 0)
})

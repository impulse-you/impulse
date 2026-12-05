// A reply goes out once. A wake that is run again (the model was busy, a record failed, two copies took the same
// person's wake at once) must see what was already sent, and two of one person's wakes never run side by side.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { identities, jobs, users } from '../src/db/repo.ts'
import { closeDb, db, q } from '../src/db/pool.ts'
import { runJob } from '../src/worker.ts'
import '../src/routes.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { ScriptedModel, uninstall, type Call } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const deps = { channel: (k: string) => (k === 'whatsapp' ? wa : undefined) }
const PHONE = '+12025550191'
let n = 0
const text = (body: string): Inbound => ({ id: `once${++n}`, channel: 'whatsapp', from: PHONE, threadId: PHONE, at: new Date(), kind: 'text', text: body } as Inbound)
const end: Call = { name: 'end_turn' }
const say = (t: string): Call => ({ name: 'send_message', input: { text: t } })
const busy = () => {
  throw Object.assign(new Error('529 {"type":"error","error":{"type":"overloaded_error"}}'), { status: 529 })
}

before(() => setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) }))
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(() => uninstall())
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create(PHONE, { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'once1@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  return u
}
/** Runs the person's waiting wake now, as a worker would. */
async function wake() {
  await q(`UPDATE jobs SET run_at = now() - interval '1 second' WHERE kind = 'agent_turn' AND done_at IS NULL`)
  const job = await jobs.claim('copy-a')
  assert.equal(job?.kind, 'agent_turn')
  await runJob(job!)
}

test('a wake put back because the model was busy, after its reply went out, is shown that reply and does not send it again', opts, async () => {
  const u = await person()
  await handleInbound(text('book a table for two at 8'), deps)
  // The reply goes out, then the model is overloaded past the SDK's own retries: the job is put back, its try not counted.
  const m = new ScriptedModel([{ calls: [say('Booked: a table for two at 8.')] }, busy, { calls: [end] }]).install()
  await wake()
  assert.deepEqual(wa.transcript(PHONE), ['Booked: a table for two at 8.'])
  const [row] = await q<{ attempts: number; done: boolean }>(`SELECT attempts, done_at IS NOT NULL AS done FROM jobs WHERE user_id = $1 AND kind = 'agent_turn'`, [u.id])
  assert.deepEqual(row, { attempts: 0, done: false }, 'put back, with its try handed back')
  await wake()
  m.done()
  // Its try was handed back, so by attempts this looks like a first try; what is on record says otherwise.
  assert.match(m.shown(2), /^## Note\nThis wake is a retry after an error/)
  assert.match(m.shown(2), /Booked: a table for two at 8\./, 'the retry is shown what it already sent')
  assert.deepEqual(wa.transcript(PHONE), ['Booked: a table for two at 8.'], 'and it went once')
})

test('a new wake that takes up the events of one put back for later is shown what that one already sent', opts, async () => {
  const u = await person()
  await handleInbound(text('book a table for two at 8'), deps)
  const m = new ScriptedModel([{ calls: [say('Booked: a table for two at 8.')] }, busy, { calls: [say('And I asked for a window seat.'), end] }]).install()
  await wake()
  // The first wake waits out the busy model. Meanwhile they write again, and a new wake runs now.
  await handleInbound(text('by the window please'), deps)
  const job = await jobs.claim('copy-a')
  assert.ok(job && job.payload && !(job.payload as { again?: boolean }).again)
  await runJob(job!)
  m.done()
  assert.match(m.shown(2), /You already sent them this[^]*Booked: a table for two at 8\./)
  assert.deepEqual(wa.transcript(PHONE), ['Booked: a table for two at 8.', 'And I asked for a window seat.'])
  assert.ok(u)
})

test('a first try of a wake is not called a retry, even when another wake replied after its message came', opts, async () => {
  const u = await person()
  await handleInbound(text('hi'), deps)
  // The wake before this one answered something else just after this message arrived.
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Done with the earlier one.', '{"origin":"reply","job":"an-earlier-wake"}')`, [u.id])
  const m = new ScriptedModel([{ calls: [say('Hello!'), end] }]).install()
  await wake()
  m.done()
  assert.doesNotMatch(m.shown(0), /retry/)
  assert.deepEqual(wa.transcript(PHONE), ['Hello!'], 'and it answers')
})

test('a reply delivered whose record then fails is still on record for the retry, and is never sent again', opts, async () => {
  await person()
  await handleInbound(text('what time is my flight?'), deps)
  // The database refuses the first write of a sent message, as in a blink of the connection.
  await q(`CREATE SEQUENCE fail_once_n`)
  await q(`CREATE OR REPLACE FUNCTION fail_once() RETURNS trigger AS $$ BEGIN
      IF nextval('fail_once_n') = 1 THEN RAISE EXCEPTION 'connection blinked'; END IF;
      RETURN NEW; END $$ LANGUAGE plpgsql`)
  await q(`CREATE TRIGGER fail_once BEFORE INSERT ON messages FOR EACH ROW WHEN (NEW.direction = 'out') EXECUTE FUNCTION fail_once()`)
  try {
    const m = new ScriptedModel([{ calls: [say('Your flight leaves at 6:40.'), end] }, { calls: [end] }]).install()
    await wake()
    assert.deepEqual(wa.transcript(PHONE), ['Your flight leaves at 6:40.'])
    const out = await q<{ body: string }>(`SELECT body FROM messages WHERE direction = 'out'`)
    assert.deepEqual(out.map((r) => r.body), ['Your flight leaves at 6:40.'], 'the send is on record')
    // Whatever happens next, a retry would see it and not send it again.
    const open = await q(`SELECT 1 FROM jobs WHERE kind = 'agent_turn' AND done_at IS NULL`)
    if (open.length) await wake()
    assert.deepEqual(wa.transcript(PHONE), ['Your flight leaves at 6:40.'], 'it went once')
    assert.ok(m)
  } finally {
    await q(`DROP TRIGGER IF EXISTS fail_once ON messages`)
    await q(`DROP SEQUENCE IF EXISTS fail_once_n`)
  }
})

test('two copies claiming the same person\'s two wakes at the same moment: only one runs', opts, async () => {
  const u = await person()
  // Two wakes for one person, both due: a slowed reply come due, and a fresh one.
  await jobs.add('agent_turn', u.id, { slow: true }, new Date(Date.now() - 1000))
  await jobs.add('agent_turn', u.id, {}, new Date(Date.now() - 500))
  // Copy A claims inside a transaction that has not committed yet; copy B claims meanwhile.
  const a = await db().connect()
  try {
    await a.query('BEGIN')
    const first = await jobs.claim('copy-a', undefined, {}, a)
    assert.equal(first?.userId, u.id)
    const second = jobs.claim('copy-b')
    await new Promise((r) => setTimeout(r, 200))
    await a.query('COMMIT')
    assert.equal(await second, undefined, 'the second copy finds the person\'s wake already running')
  } finally {
    await a.query('ROLLBACK').catch(() => {})
    a.release()
  }
  // Other kinds and other people are claimed as before.
  const other = await users.create('+12025550192', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'once2@mail.impulse.you' })
  await jobs.add('agent_turn', other.id, {})
  assert.equal((await jobs.claim('copy-b'))?.userId, other.id)
})

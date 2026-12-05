// The in-app chat must never swallow a message, either way. A message for the person goes to the app only while
// they would see it: when the chat is closed and no device took the push, it goes by their next app instead. A
// message the person writes is safe once the app has answered, even if the copy that took it stops at once.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { api, hasDb, opts, person, q, start, stop, uuid, wipe } from './helpers/chat.ts'
import { config } from '../src/config.ts'
import { identities, jobs, users } from '../src/db/repo.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { AppChannel } from '../src/gateway/adapters/app.ts'
import { sendToUser } from '../src/agent/outbox.ts'
import { setSender } from '../src/web/push.ts'
import { setState } from '../src/web/chatstate.ts'
import { runJob } from '../src/worker.ts'
import { inline, settleInline } from '../src/gateway/intake.ts'

const KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' }
let pushStatus = 201
let pushes = 0
let wa: FakeChannel

before(async () => {
  process.env.IMPULSE_LIMITS = '0'
  config.push.publicKey = 'BOrLKyMiYRrc6mCDbP3RHI1tMkpAWQbdqA6QVc8fh1Np6ZKpoSoXFgHHLFd6uXXEP0DGwzPp9ld4c4hnhUZ5H7A'
  config.push.privateKey = 'test-private-key'
  setSender(async () => (pushes++, pushStatus))
  await import('../src/gateway/wire.ts')
  await start()
})
beforeEach(async () => {
  pushStatus = 201
  pushes = 0
  wa = new FakeChannel('whatsapp')
  const app = new AppChannel()
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'app' ? app : undefined) })
  inline.on = true
  await settleInline()
  if (hasDb) await wipe()
})
after(async () => {
  await settleInline()
  setChannels(undefined)
  await stop()
})

/** Someone who chose the app, with notifications on one device, and the chat closed. */
async function appPerson(o: { whatsapp?: boolean } = {}) {
  const p = await person()
  await identities.upsert(p.u.id, 'app', p.u.id)
  if (o.whatsapp) {
    await identities.upsert(p.u.id, 'whatsapp', p.u.phone)
    await q(`INSERT INTO messages (id, user_id, channel, direction, provider_id, kind, body, meta) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', $2, 'text', 'hi', '{}')`, [p.u.id, `wamid.${uuid()}`])
  }
  await q(`UPDATE users SET channel_choice = 'app', last_user_msg_at = now(), app_seen_at = NULL WHERE id = $1`, [p.u.id])
  assert.equal((await api('/api/push/subscribe', p.cookie, { endpoint: `https://fcm.googleapis.com/fcm/send/${uuid()}`, keys: KEYS })).status, 200)
  return { ...p, me: async () => (await users.byId(p.u.id))! }
}

// ---- Impulse writing to the person ---------------------------------------------------------------------------

test('a push no device takes, with the chat closed, sends the message by the person’s next app', opts, async () => {
  const p = await appPerson({ whatsapp: true })
  pushStatus = 500
  const r = await sendToUser(await p.me(), { kind: 'text', text: 'Your table is booked' }, { origin: 'task' })
  assert.equal(pushes, 1, 'the push was tried')
  assert.equal(r.sent, true)
  assert.equal(r.channel, 'whatsapp')
  assert.deepEqual(wa.sent.map((s) => (s.message as { text?: string }).text), ['Your table is booked'])
  // It is in the app once, as a message that went by WhatsApp.
  const rows = await q<{ channel: string }>(`SELECT channel FROM messages WHERE user_id = $1 AND direction = 'out'`, [p.u.id])
  assert.deepEqual(rows.map((x) => x.channel), ['whatsapp'])
})

test('a push a device takes keeps the message in the app', opts, async () => {
  const p = await appPerson({ whatsapp: true })
  const r = await sendToUser(await p.me(), { kind: 'text', text: 'Your table is booked' }, { origin: 'task' })
  assert.equal(r.channel, 'app')
  assert.equal(wa.sent.length, 0)
})

test('with no other app, a push no device takes still leaves the message in the app', opts, async () => {
  const p = await appPerson()
  pushStatus = 500
  const r = await sendToUser(await p.me(), { kind: 'text', text: 'Your table is booked' }, { origin: 'task' })
  assert.deepEqual([r.sent, r.channel], [true, 'app'])
  assert.equal((await q(`SELECT 1 FROM messages WHERE user_id = $1 AND channel = 'app' AND direction = 'out'`, [p.u.id])).length, 1)
  // A reply to one of their messages is not tried a second time unthreaded: one push, one message.
  const again = await sendToUser(await p.me(), { kind: 'text', text: 'Done', replyTo: `${p.u.id}:${uuid()}` }, { origin: 'reply' })
  assert.deepEqual([again.sent, again.channel, pushes], [true, 'app', 2])
  assert.equal((await q(`SELECT 1 FROM messages WHERE user_id = $1 AND channel = 'app' AND direction = 'out'`, [p.u.id])).length, 2)
})

test('someone with no device that has notifications on keeps the message in the app, even one they asked for', opts, async () => {
  const p = await person()
  await identities.upsert(p.u.id, 'app', p.u.id)
  await identities.upsert(p.u.id, 'email', 'sam@example.com')
  await q(`UPDATE users SET channel_choice = 'app', app_seen_at = NULL WHERE id = $1`, [p.u.id])
  const email = new FakeChannel('email')
  const app = new AppChannel()
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'app' ? app : k === 'email' ? email : undefined) })
  const r = await sendToUser((await users.byId(p.u.id))!, { kind: 'text', text: 'Your reminder' }, { origin: 'reminder', userScheduled: true })
  assert.deepEqual([r.sent, r.channel, pushes, email.sent.length], [true, 'app', 0, 0])
})

test('a muted chat, or one open on screen, keeps the message in the app with no push', opts, async () => {
  const p = await appPerson({ whatsapp: true })
  pushStatus = 500
  await setState(p.u.id, 'impulse', { muted: true })
  assert.equal((await sendToUser(await p.me(), { kind: 'text', text: 'Quiet one' }, { origin: 'task' })).channel, 'app')
  await setState(p.u.id, 'impulse', { muted: false })
  await api('/api/chat', p.cookie)
  assert.equal((await sendToUser(await p.me(), { kind: 'text', text: 'On screen' }, { origin: 'task' })).channel, 'app')
  assert.equal(pushes, 0)
  assert.equal(wa.sent.length, 0)
})

// ---- The person writing in the app -----------------------------------------------------------------------------

test('a voice note whose first try failed before it was stored is kept by a later try, and only once', opts, async () => {
  const p = await person()
  const id = uuid()
  const providerId = `${p.u.id}:${id}`
  // Storing this one message fails the first time (the database went away for a moment, or the copy stopped).
  await q(`CREATE SEQUENCE IF NOT EXISTS fail_once`)
  await q(`CREATE OR REPLACE FUNCTION fail_once() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.provider_id = '${providerId}' AND nextval('fail_once') = 1 THEN RAISE EXCEPTION 'storage went away'; END IF; RETURN NEW; END $$`)
  await q(`CREATE TRIGGER fail_once BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION fail_once()`)
  try {
    const note = { id, voice: { key: `inbound/${p.u.id}/${uuid()}.webm`, mime: 'audio/webm', seconds: 4 } }
    await api('/api/chat/send', p.cookie, note)
    // The phone, hearing of a failure or nothing at all, sends it again with the same id.
    await api('/api/chat/send', p.cookie, note)
    await settleInline()
    // Whatever is still waiting runs, as a worker would run it.
    await q(`UPDATE jobs SET run_at = now() WHERE kind = 'inbound' AND done_at IS NULL`)
    for (let job = await jobs.claimThread(`in:app:${p.u.id}`, 'test'); job; job = await jobs.claimThread(`in:app:${p.u.id}`, 'test')) await runJob(job)
    const kept = await q<{ kind: string }>(`SELECT kind FROM messages WHERE user_id = $1 AND direction = 'in' AND provider_id = $2`, [p.u.id, providerId])
    assert.deepEqual(kept.map((k) => k.kind), ['voice_note'])
  } finally {
    await q(`DROP TRIGGER IF EXISTS fail_once ON messages`)
  }
})

test('a message sent while an earlier one of the same chat is still being handled is handled as soon as that one ends', opts, async () => {
  const p = await person()
  // The earlier one, a voice note still being worked on, holds the chat.
  await q(`INSERT INTO jobs (id, kind, user_id, payload, attempts, locked_at, heartbeat_at, locked_by) VALUES ('earlier', 'inbound', $1, '{}', 1, now(), now(), 'elsewhere')`, [`in:app:${p.u.id}`])
  const id = uuid()
  assert.equal((await api('/api/chat/send', p.cookie, { id, text: 'and one more thing' })).status, 200)
  assert.equal((await q(`SELECT 1 FROM messages WHERE provider_id = $1`, [`${p.u.id}:${id}`])).length, 0, 'it waits its turn')
  // The earlier one ends here: this copy takes the next of the chat at once, as a webhook's run does.
  const { nextInChat } = await import('../src/gateway/intake.ts')
  await q(`UPDATE jobs SET done_at = now() WHERE id = 'earlier'`)
  await nextInChat(`in:app:${p.u.id}`)
  await settleInline()
  assert.equal((await q(`SELECT 1 FROM messages WHERE provider_id = $1`, [`${p.u.id}:${id}`])).length, 1)
})

test('a message written in the app is stored before the app is answered, and the card taken off stays off', opts, async () => {
  const p = await person()
  const id = uuid()
  assert.equal((await api('/api/chat/send', p.cookie, { id, text: 'look at https://example.com/x', noCard: true })).status, 200)
  const [m] = await q<{ meta: { preview?: string } }>(`SELECT meta FROM messages WHERE provider_id = $1`, [`${p.u.id}:${id}`])
  assert.equal(m!.meta.preview, 'none')
})

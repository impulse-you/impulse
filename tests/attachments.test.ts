import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { events, identities, users } from '../src/db/repo.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { withAttachments } from '../src/agent/turn.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { config } from '../src/config.ts'

const opts = { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

test('a photo the person sends is kept and shown to the model as an image (R2.11)', opts, async () => {
  const u = await users.create('+15550004000', { status: 'active', agentEmail: 'att001@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', '+15550004000')
  const wa = Object.assign(new FakeChannel('whatsapp'), { media: async () => ({ data: new Uint8Array(PNG), mime: 'image/png' }) })
  await handleInbound({ id: 'img1', channel: 'whatsapp', from: '+15550004000', threadId: '+15550004000', at: new Date(), kind: 'text', text: 'what is this?', attachments: [{ url: 'wa-media:123', mime: 'image/png' }] }, { channel: () => wa })
  const evs = await events.pending(u.id)
  const att = (evs[0]!.payload as { attachments: Array<{ url: string }> }).attachments[0]!
  assert.match(att.url, new RegExp(`^r2:inbound/${u.id}/.+\\.png$`))
  const input = await withAttachments('context', evs)
  assert.ok(Array.isArray(input))
  assert.equal((input as Array<{ type: string }>)[1]!.type, 'image')
})

// A few bytes standing in for a recording; nothing here decodes them.
const OGG = Buffer.from('OggS-made-up-voice-note')

test('a voice note keeps its sound, not only its words (R2.26)', opts, async () => {
  const { q } = await import('../src/db/pool.ts')
  const { getObject } = await import('../src/storage/r2.ts')
  const u = await users.create('+15550004001', { status: 'active', agentEmail: 'att002@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', '+15550004001')
  const asked: string[] = []
  const wa = Object.assign(new FakeChannel('whatsapp'), { media: async (ref: string) => (asked.push(ref), { data: new Uint8Array(OGG), mime: 'audio/ogg; codecs=opus' }) })
  const note = { id: 'vn1', channel: 'whatsapp', from: '+15550004001', threadId: '+15550004001', at: new Date(), kind: 'voice_note', audio: { url: 'wa-media:777', mime: 'audio/ogg; codecs=opus' } } as const
  await handleInbound(note as never, { channel: () => wa, transcribe: async () => 'book the usual table' })
  const [row] = await q<{ body: string; url: string; mime: string }>(`SELECT body, meta->'audio'->>'url' AS url, meta->'audio'->>'mime' AS mime FROM messages WHERE provider_id = 'vn1'`)
  assert.equal(row!.body, '[voice note] book the usual table')
  assert.match(row!.url, new RegExp(`^r2:inbound/${u.id}/.+\\.ogg$`), 'the row points at our own copy, not at WhatsApp')
  assert.equal(row!.mime, 'audio/ogg')
  assert.deepEqual(asked, ['wa-media:777'], 'fetched once, for the words and the copy both')
  const kept = await getObject(row!.url.slice(3))
  assert.deepEqual(Buffer.from(kept!.data), OGG)
  // The agent is told the same place.
  assert.equal(((await events.pending(u.id))[0]!.payload as { audio: { url: string } }).audio.url, row!.url)

  // If the words cannot be made out, the sound is still kept; if the sound cannot be fetched, nothing changes.
  await handleInbound({ ...note, id: 'vn2' } as never, { channel: () => wa, transcribe: async () => { throw new Error('speech model down') } })
  const [second] = await q<{ body: string; url: string }>(`SELECT body, meta->'audio'->>'url' AS url FROM messages WHERE provider_id = 'vn2'`)
  assert.equal(second!.body, '[voice note]')
  assert.match(second!.url, /^r2:inbound\//)
  const down = Object.assign(new FakeChannel('whatsapp'), { media: async () => { throw new Error('gone') } })
  await handleInbound({ ...note, id: 'vn3' } as never, { channel: () => down, transcribe: async () => 'unused' })
  const [third] = await q<{ url: string }>(`SELECT meta->'audio'->>'url' AS url FROM messages WHERE provider_id = 'vn3'`)
  assert.equal(third!.url, 'wa-media:777', 'the reference it came with is kept, as before')
})

test('older voice notes are fetched and kept while the provider still has them', opts, async () => {
  const { q } = await import('../src/db/pool.ts')
  const { messages } = await import('../src/db/repo.ts')
  const { keepOldNotes } = await import('../src/gateway/keep.ts')
  const u = await users.create('+15550004002', { status: 'active', agentEmail: 'att003@mail.impulse.you' })
  const add = (id: string, url: string) => messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: id, replyTo: null, kind: 'voice_note', body: '[voice note] hello', meta: { audio: { url, mime: 'audio/ogg; codecs=opus' }, ack: '🎧' }, taskId: null })
  await add('old1', 'wa-media:1')
  await add('old2', 'wa-media:expired')
  await add('new1', `r2:inbound/${u.id}/already.ogg`)
  const wa = Object.assign(new FakeChannel('whatsapp'), { media: async (ref: string) => { if (ref.endsWith('expired')) throw new Error('404 from the provider'); return { data: new Uint8Array(OGG), mime: 'audio/ogg; codecs=opus' } } })
  assert.deepEqual(await keepOldNotes(() => wa), { found: 2, kept: 1, gone: 1 })
  const rows = await q<{ provider_id: string; url: string; ack: string }>(`SELECT provider_id, meta->'audio'->>'url' AS url, meta->>'ack' AS ack FROM messages ORDER BY provider_id`)
  const by = Object.fromEntries(rows.map((r) => [r.provider_id, r]))
  assert.match(by.old1!.url, new RegExp(`^r2:inbound/${u.id}/.+\\.ogg$`))
  assert.equal(by.old1!.ack, '🎧', 'the rest of what the row holds is untouched')
  assert.equal(by.old2!.url, 'wa-media:expired', 'one the provider no longer has is left as it was, and counted')
  assert.equal(by.new1!.url, `r2:inbound/${u.id}/already.ogg`)
  assert.deepEqual(await keepOldNotes(() => wa), { found: 1, kept: 0, gone: 1 }, 'run again, it only retries what is still not kept')
})

test('a voice note Impulse sends keeps the link to its sound', opts, async () => {
  const { q } = await import('../src/db/pool.ts')
  const { sendToUser } = await import('../src/agent/outbox.ts')
  const { setChannels } = await import('../src/gateway/channels.ts')
  const u = await users.create('+15550004003', { status: 'active', agentEmail: 'att004@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', '+15550004003')
  await q('UPDATE users SET last_user_msg_at = now() WHERE id = $1', [u.id])
  const wa = new FakeChannel('whatsapp')
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  await sendToUser((await users.byId(u.id))!, { kind: 'voice_note', audio: { url: 'https://app.impulse.you/m/voice/x.ogg?s=1', mime: 'audio/ogg' }, transcript: 'Your table is booked.' }, { origin: 'reply', channel: 'whatsapp' })
  const [row] = await q<{ body: string; url: string }>(`SELECT body, meta->'audio'->>'url' AS url FROM messages WHERE direction = 'out'`)
  assert.equal(row!.body, 'Your table is booked.')
  assert.equal(row!.url, 'https://app.impulse.you/m/voice/x.ogg?s=1')
})

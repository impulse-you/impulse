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

// An Instinct export sent in a chat (WhatsApp, iMessage, Telegram, SMS or the app): once kept, a zip is checked from
// its directory and README alone, and only a real Instinct export starts the import (src/import/chat.ts). The file
// stays as the person's own attachment; only an upload from Settings is deleted once read.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, users, type Job } from '../src/db/repo.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { instinctsIn } from '../src/import/chat.ts'
import { instinctImport } from '../src/import/run.ts'
import { describeAttachments } from '../src/agent/context.ts'
import { headObject, putObject } from '../src/storage/r2.ts'
import { makeZip } from './helpers/zipmake.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const saved = process.env.IMPULSE_RUN_INLINE
beforeEach(async () => {
  delete process.env.IMPULSE_RUN_INLINE
  delete process.env.IMPULSE_LIMITS
  if (hasDb) await wipe()
})
afterEach(() => {
  if (saved === undefined) delete process.env.IMPULSE_RUN_INLINE
  else process.env.IMPULSE_RUN_INLINE = saved
})
after(async () => {
  if (hasDb) await closeDb()
})

let n = 0
const person = () => users.create(`+3519300${String(++n).padStart(5, '0')}`, { country: 'PT', timeZone: 'Europe/Lisbon', status: 'active', agentEmail: `chatimp${n}@mail.impulse.you` })
const instinct = () => makeZip([{ name: 'README.md', data: '# Your Instinct data\n' }, { name: 'what-instinct-knows/memory.md', data: '# What Instinct remembers\n\n## Sam\n\n- Prefers oat milk.\n' }])
const kept = async (userId: string, data: Buffer | string, ext = 'zip') => {
  const key = `inbound/${userId}/${randomUUID()}.${ext}`
  await putObject(key, typeof data === 'string' ? Buffer.from(data) : data, ext === 'zip' ? 'application/zip' : 'application/octet-stream')
  return key
}
const queued = (userId: string) => q<{ id: string; payload: { key: string } }>(`SELECT id, payload FROM jobs WHERE kind = 'instinct_import' AND user_id = $1`, [userId])

test('an Instinct export sent in a chat starts the import once, and other files are left as they are', opts, async () => {
  const u = await person()
  const real = await kept(u.id, instinct())
  const impulse = await kept(u.id, makeZip([{ name: 'README.md', data: '# Your Impulse data\n' }]))
  const photos = await kept(u.id, makeZip([{ name: 'beach.jpg', data: 'x' }]))
  const notZip = await kept(u.id, 'just words, called a zip', 'zip')
  const pdf = await kept(u.id, '%PDF-1.4', 'pdf')
  const out = await instinctsIn(u, [
    { url: `r2:${real}`, mime: 'application/zip', name: 'instinct-data-2026-12-06.zip' },
    { url: `r2:${impulse}`, mime: 'application/zip', name: 'impulse-data.zip' },
    { url: `r2:${photos}`, mime: 'application/zip', name: 'photos.zip' },
    { url: `r2:${notZip}`, mime: 'application/zip', name: 'odd.zip' },
    { url: `r2:${pdf}`, mime: 'application/pdf', name: 'ticket.pdf' },
    { url: 'https://example.com/not-kept.zip', mime: 'application/zip', name: 'not-kept.zip' },
  ])
  assert.deepEqual(out.map((a) => !!a.instinct), [true, false, false, false, false, false])
  const jobs = await queued(u.id)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0]!.payload.key, real)
  // The same message seen twice (a retried job) queues nothing more.
  await instinctsIn(u, [{ url: `r2:${real}`, mime: 'application/zip', name: 'instinct-data.zip' }])
  assert.equal((await queued(u.id)).length, 1)
})

test('a zip in someone else’s folder is never read, and a person past the day’s imports is not started again', opts, async () => {
  const u = await person()
  const other = await person()
  const theirs = await kept(other.id, instinct())
  assert.equal((await instinctsIn(u, [{ url: `r2:${theirs}`, mime: 'application/zip', name: 'x.zip' }]))[0]!.instinct, undefined)
  for (let i = 0; i < 3; i++) await instinctsIn(u, [{ url: `r2:${await kept(u.id, instinct())}`, mime: 'application/zip', name: 'x.zip' }])
  const fourth = await instinctsIn(u, [{ url: `r2:${await kept(u.id, instinct())}`, mime: 'application/zip', name: 'x.zip' }])
  assert.equal(fourth[0]!.instinct, undefined, 'three a day per person, as from Settings')
  assert.equal((await queued(u.id)).length, 3)
})

test('the import reads a file sent in chat and leaves it there, as the person’s own attachment', opts, async () => {
  const u = await person()
  const key = await kept(u.id, instinct())
  const job: Job = { id: randomUUID(), kind: 'instinct_import', userId: u.id, payload: { key }, attempts: 0 }
  await instinctImport(job, (async () => ({ sent: true })) as never)
  const [call] = await q<{ then_payload: { key: string } }>(`SELECT then_payload FROM batch_calls WHERE user_id = $1`, [u.id])
  assert.equal(call!.then_payload.key, key)
  assert.ok(await headObject(key), 'still in the chat')
})

test('the agent is told an Instinct export is being brought over, so it acknowledges it and does not open it', () => {
  const said = describeAttachments([{ url: 'r2:inbound/u/a.zip', mime: 'application/zip', name: 'instinct-data.zip', instinct: true }, { url: 'r2:inbound/u/b.pdf', mime: 'application/pdf', name: 'ticket.pdf' }])
  assert.match(said, /instinct-data\.zip r2:inbound\/u\/a\.zip \(their Instinct data export: it is being brought over/)
  assert.match(said, /ticket\.pdf r2:inbound\/u\/b\.pdf/)
})

test('end to end on WhatsApp: a document that is an Instinct export is kept, its import started, and the agent told', opts, async () => {
  process.env.IMPULSE_LIMITS = '0'
  const wa = new FakeChannel('whatsapp')
  const zip = instinct()
  // WhatsApp hands a document over by its media id; the channel fetches its bytes.
  const media = async () => ({ data: new Uint8Array(zip), mime: 'application/zip' })
  Object.assign(wa, { media })
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  const u = await person()
  await identities.upsert(u.id, 'whatsapp', u.phone)
  const msg = { id: `wamid.${randomUUID()}`, channel: 'whatsapp', from: u.phone, threadId: u.phone, at: new Date(), kind: 'text', text: '', attachments: [{ url: 'wa-media:123', mime: 'application/zip', name: 'instinct-data-2026-12-06.zip' }] } as Inbound
  await handleInbound(msg, { channel: (k: string) => (k === 'whatsapp' ? wa : undefined) })
  const jobs = await queued(u.id)
  assert.equal(jobs.length, 1)
  assert.match(jobs[0]!.payload.key, new RegExp(`^inbound/${u.id}/`))
  const [ev] = (await events.pending(u.id)).filter((e) => e.kind === 'message')
  const files = (ev!.payload as { attachments?: Array<{ instinct?: true; url: string }> }).attachments ?? []
  assert.deepEqual(files.map((f) => [f.url, f.instinct]), [[`r2:${jobs[0]!.payload.key}`, true]])
})

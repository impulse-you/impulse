// What the agent is shown of what it knows about a person. Instinct answers from what it knows whatever words
// the request uses; Impulse found a note only when the message shared a word with it, and a voice note shared
// none at all, since what was searched was its "[voice note]" stand-in instead of what was said.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, memory, users } from '../src/db/repo.ts'
import { buildContext } from '../src/agent/context.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0

beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

async function person() {
  return users.create(`+9198000071${String(++n).padStart(2, '0')}`, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `recall${n}@mail.impulse.you` })
}
/** A note written `days` ago, so newer ones come before it when nothing else ranks them. */
async function noteFrom(userId: string, days: number, kind: string, text: string, subject?: string) {
  const id = await memory.add(userId, kind, text, subject)
  await q(`UPDATE memory_notes SET created_at = now() - make_interval(days => $2), updated_at = now() - make_interval(days => $2) WHERE id = $1`, [id, days])
  return id
}
/** The section of the context headed `title`, up to the next heading. */
const section = (ctx: string, title: string) => ctx.split('\n## ').find((s) => s.startsWith(title)) ?? ''
const relevant = (ctx: string) => section(ctx, 'What you remember that may be relevant')

test('a voice note finds what is remembered from what was said in it, however long it runs before the point', opts, async () => {
  const u = await person()
  await noteFrom(u.id, 40, 'timeline', 'Gate code at Mum\'s flat in Bandra is 4521')
  // Twenty later notes on other things, so the old one is found only by what the voice note says.
  for (let i = 0; i < 20; i++) await noteFrom(u.id, 20 - i, 'timeline', `Paid instalment ${i + 1} of the car loan`)
  // A real voice note: the event's text is the stand-in, and the words are in its transcript.
  await events.add(u.id, 'message', {
    channel: 'whatsapp', providerId: 'wamid.vn1', kind: 'voice_note', text: '[voice note]',
    audio: { url: 'r2:inbound/x/vn1.ogg', mime: 'audio/ogg' },
    transcript: 'Hey so I was just thinking, like, before we head over there on Sunday, could you remind me what the gate code is at Mum\'s place in Bandra',
  })
  const ctx = await buildContext((await users.byId(u.id))!, await events.pending(u.id))
  assert.match(relevant(ctx), /Gate code at Mum's flat in Bandra is 4521/)
})

test('a file sent without words finds what is remembered from its name, and one with a caption from the caption', opts, async () => {
  const u = await person()
  await noteFrom(u.id, 40, 'timeline', 'Passport renewal appointment at the Bandra passport office on 14 Jan')
  await noteFrom(u.id, 41, 'timeline', 'Applied for the Schengen visa for the Paris trip')
  for (let i = 0; i < 20; i++) await noteFrom(u.id, 20 - i, 'timeline', `Paid instalment ${i + 1} of the car loan`)
  const photo = (name: string) => ({ url: `r2:inbound/${u.id}/${name}`, mime: 'image/jpeg', name })
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.f1', kind: 'text', text: '', attachments: [photo('passport-scan.jpg')] })
  let ctx = await buildContext((await users.byId(u.id))!, await events.pending(u.id))
  assert.match(relevant(ctx), /Passport renewal appointment/)
  await events.consume((await events.pending(u.id)).map((e) => e.id))
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.f2', kind: 'text', text: 'is this the right one for the schengen visa?', attachments: [photo('IMG_2041.jpg')] })
  ctx = await buildContext((await users.byId(u.id))!, await events.pending(u.id))
  assert.match(relevant(ctx), /Applied for the Schengen visa/)
})

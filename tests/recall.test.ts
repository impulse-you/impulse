// What the agent is shown of what it knows about a person. Instinct answers from what it knows whatever words
// the request uses; Impulse found a note only when the message shared a word with it, and a voice note shared
// none at all, since what was searched was its "[voice note]" stand-in instead of what was said.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, memory, tasks, users } from '../src/db/repo.ts'
import { buildContext } from '../src/agent/context.ts'
import { runTask, setBrowserFactory } from '../src/agent/task.ts'
import { callBrief } from '../src/voice/brief.ts'
import { ScriptedModel, resultText, uninstall } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0

before(() => {
  process.env.IMPULSE_LIMITS = '0'
  setBrowserFactory(async () => { throw new Error('no browser is needed for this') })
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(() => uninstall())
after(async () => {
  setBrowserFactory(undefined)
  if (hasDb) await closeDb()
})

async function person() {
  return users.create(`+9198000071${String(++n).padStart(2, '0')}`, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `recall${n}@mail.impulse.you` })
}
/** A note written `days` ago, so newer ones come before it when nothing else ranks them. */
async function noteFrom(userId: string, days: number, kind: string, text: string, subject?: string) {
  const id = await memory.add(userId, kind, text, subject)
  await q(`UPDATE memory_notes SET created_at = now() - make_interval(secs => $2::float8 * 86400), updated_at = now() - make_interval(secs => $2::float8 * 86400) WHERE id = $1`, [id, days])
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

/** A person who said once that they are vegetarian, whose wife has a peanut allergy, and who has one habit. */
async function knownPerson() {
  const u = await person()
  await noteFrom(u.id, 30, 'preference', 'Is vegetarian', 'diet')
  await noteFrom(u.id, 31, 'person', 'Allergic to peanuts', 'Priya (wife)')
  await noteFrom(u.id, 32, 'pattern', 'Leaves for the airport about 2h45m before domestic flights, by Uber (evidence: 3 trips; confidence high)', 'airport-departure')
  return u
}
const ask = async (userId: string, text: string) => {
  await events.add(userId, 'message', { channel: 'whatsapp', providerId: `wamid.${++n}`, kind: 'text', text })
  return buildContext((await users.byId(userId))!, await events.pending(userId))
}

test('what they prefer, the people in their life and their habits reach every reply, whatever words it uses', opts, async () => {
  const u = await knownPerson()
  // Newer observations that share the request's own words, which is what crowded the rest out.
  for (let i = 0; i < 20; i++) await noteFrom(u.id, 20 - i, 'observation', `Dinner with the sales team on Friday ${i + 1} Nov at Olive`, 'google')
  const known = section(await ask(u.id, 'book dinner Friday'), 'What you know about them')
  assert.match(known, /\[preference: diet\] Is vegetarian/)
  assert.match(known, /\[person: Priya \(wife\)\] Allergic to peanuts/)
  assert.match(known, /\[pattern: airport-departure\] Leaves for the airport/)
})

test('observations are picked by what the request is about, not only by the words it shares with them', opts, async () => {
  const u = await knownPerson()
  await noteFrom(u.id, 30, 'observation', 'Swiggy order on 2 Nov: paneer tikka and dal from Punjab Grill', 'google')
  await noteFrom(u.id, 31, 'observation', 'Flight 6E-2134 to Goa on 12 Dec at 07:40', 'google')
  for (let i = 0; i < 15; i++) await noteFrom(u.id, 15 - i, 'observation', `Electricity bill of 2,340 rupees due on ${i + 1} Dec`, 'google')
  // Mail is full of bookings and weekdays, which share words with the request and would take every place.
  for (let i = 0; i < 10; i++) await noteFrom(u.id, 20 - i, 'observation', `Hotel booking confirmed for Friday ${i + 1} Dec in Udaipur`, 'google')
  const seen = section(await ask(u.id, 'book dinner Friday'), 'Recent observations')
  assert.match(seen, /Swiggy order on 2 Nov/, 'about food, though it shares no word with the request')
  assert.doesNotMatch(seen, /Flight 6E-2134/, 'not about food, and too old to be among the newest')
  assert.match(seen, /Electricity bill of 2,340 rupees due on 15 Dec/, 'the newest are still shown')
})

test('when more is known than there is room for, what the request is about comes first and the rest is counted', opts, async () => {
  const u = await knownPerson()
  for (let i = 0; i < 100; i++) await noteFrom(u.id, 29 - i / 10, 'preference', `Likes the colour number ${i + 1} on things around the house`, 'home')
  const known = section(await ask(u.id, 'book dinner Friday'), 'What you know about them')
  assert.match(known, /Is vegetarian/, 'the oldest of them, but it is about food')
  assert.match(known, /Allergic to peanuts/, 'the people in their life have their own room')
  const more = Number(known.match(/(\d+) more notes about them are not shown here; recall finds them/)?.[1])
  assert.ok(more > 0 && more < 101, `the rest are counted (${more})`)
})

test('a task can recall what is known about its own person, and nothing of anyone else', opts, async () => {
  const u = await knownPerson()
  const other = await person()
  await memory.add(other.id, 'person', 'Allergic to shellfish', 'Ravi (husband)')
  await noteFrom(u.id, 50, 'timeline', 'Anniversary dinner at Masque on 3 Mar, Priya loved the tasting menu')
  const t = await tasks.create(u.id, 'Book a table for Friday', null, 'whatsapp', 'Book a table for two on Friday at 8pm somewhere good in Bandra.', false)
  const m = new ScriptedModel([
    { calls: [{ name: 'recall', input: { query: 'Priya allergic tasting menu' } }] },
    { calls: [{ name: 'finish', input: { result: 'Found two places that suit Priya.', success: true } }] },
  ]).install()
  await runTask({ id: 'j1', kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
  assert.ok(m.requests[0]!.tools!.some((x) => x.name === 'recall'), 'the task has recall')
  assert.match(m.shown(), /Is vegetarian/, 'and is told what is known about them from the start')
  assert.match(m.shown(), /Priya \(wife\): Allergic to peanuts/)
  const found = resultText(m.results(1)[0])
  assert.match(found, /Allergic to peanuts/)
  assert.match(found, /Masque on 3 Mar/)
  assert.doesNotMatch(found, /shellfish/)
  m.done()
})

test('on a call, the voice is told what is remembered about them however many observations there are', opts, async () => {
  const u = await knownPerson()
  for (let i = 0; i < 30; i++) await noteFrom(u.id, 20 - i / 2, 'observation', `Electricity bill of 2,340 rupees due on ${i + 1} Dec`, 'google')
  const said = await callBrief((await users.byId(u.id))!)
  assert.match(said, /What you remember about them:[^]*Is vegetarian/)
  assert.match(said, /Allergic to peanuts/)
})

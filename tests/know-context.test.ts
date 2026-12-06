// What the agent is shown of who the person is: their profile, their last few days, and how they deal with Impulse,
// each within its room. Nothing is read up front from their accounts, so there is no summary of a read to show.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { memory, users, type AgentEvent } from '../src/db/repo.ts'
import { buildContext, describeEvent } from '../src/agent/context.ts'
import { RECENT_DAYS_CHARS } from '../src/memory/day.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create(`+3519100000${String(++n).padStart(2, '0')}`, { country: 'PT', timeZone: 'Europe/Lisbon', status: 'active', agentEmail: `ctx${n}@mail.impulse.you` })
  return (await users.byId(u.id))!
}
const hi: AgentEvent = { id: 'e1', kind: 'message', payload: { channel: 'whatsapp', providerId: 'p1', kind: 'text', text: 'hi' }, createdAt: new Date() }
const day = (userId: string, d: string, text: string) => q(`INSERT INTO days (user_id, day, text) VALUES ($1, $2, $3)`, [userId, d, text])

test('the profile is shown once there is one, and no summary of a read of their account ever is', opts, async () => {
  const u = await person()
  // A summary left by the read before it was dropped, until the cleanup removes it: never shown.
  await q(`INSERT INTO memory_notes (id, user_id, kind, text, source) VALUES (gen_random_uuid()::text, $1, 'summary', 'Close to Ana. Flies to Porto most months.', 'google:summary')`, [u.id])
  let shown = await buildContext(u, [hi])
  assert.doesNotMatch(shown, /## Who they are|Google account\n|Flies to Porto most months/)
  await memory.add(u.id, 'profile', 'Rui runs a surf school in Ericeira (in their words) and wants more bookings for spring.')
  shown = await buildContext(u, [hi])
  assert.match(shown, /\n## Who they are \(your profile of them; each claim says how you know it\)\nRui runs a surf school in Ericeira \(in their words\) and wants more bookings for spring\.\n/)
  assert.doesNotMatch(shown, /What you remember that may be relevant[^#]*surf school/, 'the profile is not shown twice')
})

test('a connection is told as a connection, with what was noticed, and nothing said to be learned from it', () => {
  const line = describeEvent({ id: 'c', kind: 'connection', payload: { provider: 'google', summary: 'Your flight to Porto is on Friday.', learned: ['Close to Ana'] }, createdAt: new Date('2026-12-07T10:00:00Z') }, 'Europe/Lisbon')
  assert.match(line, /The person connected google\. Your flight to Porto is on Friday\.$/)
})

test('the last three days are shown oldest first, within their room', opts, async () => {
  const u = await person()
  await day(u.id, '2026-12-01', '- 09:00 on WhatsApp. The oldest day, not shown.')
  await day(u.id, '2026-12-03', '- 10:00 on WhatsApp. They asked for a dentist. Impulse booked one for Monday.')
  await day(u.id, '2026-12-04', '- 11:00 on Telegram. They asked about the weather in Porto.')
  await day(u.id, '2026-12-05', '- 08:00 on WhatsApp. They asked for a cab. Impulse booked it for 08:30.')
  const shown = await buildContext(u, [hi])
  assert.match(shown, /## The last few days \(what they asked and what you did\)\nThu 03 Dec\n- 10:00 on WhatsApp\. They asked for a dentist\. Impulse booked one for Monday\.\nFri 04 Dec\n- 11:00 on Telegram[^\n]*\nSat 05 Dec\n- 08:00 on WhatsApp/)
  assert.doesNotMatch(shown, /The oldest day/)
  // Long days are cut, newest kept first, so the section never passes its room.
  const long = Array.from({ length: 40 }, (_, i) => `- ${String(i).padStart(2, '0')}:00 on WhatsApp. They asked for something and Impulse did it.`).join('\n')
  await q(`UPDATE days SET text = $2 WHERE user_id = $1`, [u.id, long])
  const again = await buildContext(u, [hi])
  const section = again.split('## The last few days (what they asked and what you did)\n')[1]!.split('\n## ')[0]!
  assert.ok(section.length <= RECENT_DAYS_CHARS + 10, `${section.length} characters`)
  assert.match(section, /^Sat 05 Dec\n- 00:00/, 'only the newest fits')
})

test('how they deal with Impulse is shown with what is known about them, and only there', opts, async () => {
  const u = await person()
  await memory.add(u.id, 'style', 'Wants the exact total before any payment.', 'before paying', 'inferred')
  const shown = await buildContext(u, [{ ...hi, payload: { ...hi.payload, text: 'can you pay the gas bill' } }])
  assert.match(shown, /How they deal with you, learned from what they did:\n- \[style: before paying\] Wants the exact total before any payment\. \(inferred\)/)
  assert.equal(shown.split('Wants the exact total').length, 2, 'once')
})

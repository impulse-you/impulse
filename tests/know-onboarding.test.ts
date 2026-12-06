// A new person's first week, as Instinct does it: the intro asks one thing, then over the first conversations
// Impulse learns what takes most of their time and what they most want to get done or hand off, one question at a
// time, keeping their answers in their own words. Their invite link is offered once, with the first real value
// they are pleased with, and never again unasked; asked for, it is always given.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { identities, memory, users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { buildContext, INVITE_OFFERED, ONBOARDING_ASKED } from '../src/agent/context.ts'
import { mainTools } from '../src/agent/tools.ts'
import { MAIN_SYSTEM } from '../src/agent/prompts.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { ScriptedModel, resultText, uninstall, type Call } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const deps = { channel: (k: string) => (k === 'whatsapp' ? wa : undefined) }
const PHONE = '+12025550477'
let n = 0
const text = (body: string): Inbound => ({ id: `ob${++n}`, channel: 'whatsapp', from: PHONE, threadId: PHONE, at: new Date(), kind: 'text', text: body } as Inbound)
const end: Call = { name: 'end_turn' }
const say = (t: string, extra: Record<string, unknown> = {}): Call => ({ name: 'send_message', input: { text: t, ...extra } })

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
  const u = await users.create(PHONE, { country: 'US', timeZone: 'America/Chicago', status: 'active', agentEmail: 'onb1@mail.impulse.you' })
  await users.update(u.id, { name: 'Jo Park' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  return (await users.byId(u.id))!
}
async function turn(u: { id: string }, body: string, calls: Call[]) {
  await handleInbound(text(body), deps)
  const m = new ScriptedModel([{ calls }]).install()
  await agentTurn(u.id)
  m.done()
  return m.shown()
}
const ev = { id: 'e', kind: 'message', payload: { channel: 'whatsapp', providerId: 'p', kind: 'text', text: 'hi' }, createdAt: new Date() }

test('after the intro, what is still unknown is asked, one question at a time, until it is known', opts, async () => {
  const u = await person()
  const intro = await turn(u, 'hey', [say('Hi Jo, I am Impulse. What would you most like to hand off first?'), end])
  assert.doesNotMatch(intro, /## Getting to know them/, 'the intro asks its one question itself')
  assert.match(intro, /Then ask one question: what they would most like to get done or hand off first \(set getting_to_know "goal" on that message\)/)
  const second = await turn(u, 'mostly my inbox, honestly', [say('Got it.'), end])
  assert.match(second, /## Getting to know them\nNever asked yet: what takes most of their time \(getting_to_know "time"\) and what they most want to get done or hand off \(getting_to_know "goal"\)\. You may ask one of them, once ever[^\n]*nothing they are waiting on is urgent, never on two replies in a row[^\n]*one reply in four or five[^\n]*remember it in their own words with basis said/)
  // Their answer is kept as theirs, and the profile is due to be written again from it.
  const remember = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'remember')!
  await remember.run({ kind: 'goal', text: 'Wants to hand off their inbox', basis: 'said' })
  assert.ok((await users.byId(u.id))!.profileDueAt, 'the profile is due')
  const third = await turn(u, 'thanks', [say('Any time.'), end])
  assert.match(third, /Never asked yet: what takes most of their time \(getting_to_know "time"\)\. /)
  await memory.add(u.id, 'fact', 'Most of their time goes to running a dental clinic', 'their time', 'said')
  assert.doesNotMatch(await buildContext(u, [ev as never]), /## Getting to know them/)
})

test('someone who joined long ago and never said their goal is asked once; asked and ignored, never again', opts, async () => {
  const u = await person()
  await turn(u, 'hey', [say('Hi Jo.'), end])
  await q(`UPDATE users SET created_at = now() - interval '10 days' WHERE id = $1`, [u.id])
  await memory.add(u.id, 'fact', 'Most of their time goes to the clinic', 'their time', 'said')
  const shown = await turn(u, 'can you find me a plumber', [say('On it. And what would you most like to hand off to me, beyond today?', { getting_to_know: 'goal' }), end])
  assert.match(shown, /## Getting to know them\nNever asked yet: what they most want to get done or hand off \(getting_to_know "goal"\)\./)
  assert.deepEqual(await q(`SELECT payload->>'question' AS question, consumed_at IS NOT NULL AS consumed FROM events WHERE user_id = $1 AND kind = $2`, [u.id, ONBOARDING_ASKED]), [{ question: 'goal', consumed: true }])
  // They never answer it: it is not asked again.
  const later = await turn(u, 'found one?', [say('Yes, one can come at 5.'), end])
  assert.doesNotMatch(later, /## Getting to know them/)
  // Nor is the invite offered: that is for the first week only.
  assert.doesNotMatch(later, /## Their invite link/)
})

test('someone whose goal and time are known is not asked, however new', opts, async () => {
  const u = await person()
  await turn(u, 'hey', [say('Hi Jo.'), end])
  await memory.add(u.id, 'goal', 'Wants to grow the clinic', 'work', 'said')
  await memory.add(u.id, 'fact', 'Most of their time goes to the clinic', 'their time', 'said')
  assert.doesNotMatch(await buildContext(u, [ev as never]), /## Getting to know them/)
})

test('nothing is asked on a wake they did not start', opts, async () => {
  const u = await person()
  await turn(u, 'hey', [say('Hi Jo.'), end])
  const timer = { id: 't', kind: 'timer', payload: { kind: 'reminder', title: 'Call the bank', scheduleId: 's1' }, createdAt: new Date() }
  assert.doesNotMatch(await buildContext(u, [timer as never]), /## Getting to know them/)
})

test('the invite link is offered once in the first week, and never again unasked; asked for, it is always given', opts, async () => {
  const u = await person()
  const first = await buildContext(u, [ev as never])
  assert.match(first, /## Their invite link \(offer it once, at the right moment\)\nYou have not offered their invite link yet\. Offer it once, in the same message where they first thank you for something real you did for them[^\n]*never before that and never with a greeting[^\n]*If they ignore it or say no, never raise it again on your own\./)
  const tool = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'get_invite_link')!
  assert.match(String(await tool.run({})), /https?:\/\/\S+\/invite\/[a-z0-9]+/)
  assert.deepEqual(await q(`SELECT kind, consumed_at IS NOT NULL AS consumed FROM events WHERE user_id = $1 AND kind = $2`, [u.id, INVITE_OFFERED]), [{ kind: INVITE_OFFERED, consumed: true }])
  assert.doesNotMatch(await buildContext(u, [ev as never]), /## Their invite link/)
  // With the offer closed, the standing rule is never to raise it unasked.
  assert.match(MAIN_SYSTEM, /Offer their invite link only when the context says the offer is still open, or when they ask for it \(then always give it\)\./)
  // Asked for again later, it is given again.
  const m = new ScriptedModel([{ calls: [{ name: 'get_invite_link' }] }, { calls: [say('Here it is.'), end] }])
  await handleInbound(text('send me my invite link again'), deps)
  m.install()
  await agentTurn(u.id)
  m.done()
  assert.match(resultText(m.results(1)[0]), /https?:\/\/\S+\/invite\/[a-z0-9]+/)
})

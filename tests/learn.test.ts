// Learning from something said once, as Instinct does: "my wife Priya is allergic to peanuts" is kept from the
// one mention and used later, without the agent having to think of calling remember. A scripted model stands in
// for both the agent and the fast model, so every model call a test makes is one it expected.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { events, identities, memory, users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { mainTools } from '../src/agent/tools.ts'
import { config } from '../src/config.ts'
import { LEARN_RULE, learnFrom, mayBeAboutThem } from '../src/memory/learn.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { ScriptedModel, uninstall, type Call } from './helpers/model.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const deps = { channel: (k: string) => (k === 'whatsapp' ? wa : undefined) }
const PHONE = '+919800000841'
let n = 0
const text = (body: string): Inbound => ({ id: `ln${++n}`, channel: 'whatsapp', from: PHONE, threadId: PHONE, at: new Date(), kind: 'text', text: body } as Inbound)
const end: Call = { name: 'end_turn' }
const say = (t: string): Call => ({ name: 'send_message', input: { text: t } })
const priya = { kind: 'person', subject: 'Priya (wife)', text: 'Priya (wife) is allergic to peanuts' }

before(() => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  process.env.IMPULSE_LEARN = '1'
})
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  wa.sent.length = 0
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(() => uninstall())
after(async () => {
  delete process.env.IMPULSE_LEARN
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'learn1@mail.impulse.you' })
  await users.update(u.id, { name: 'Sam Rao' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  return (await users.byId(u.id))!
}
/** The person writes and the agent takes its turn; `m` scripts the agent and any fast-model decisions. */
async function turn(u: { id: string }, body: string, m: ScriptedModel) {
  await handleInbound(text(body), deps)
  m.install()
  await agentTurn(u.id)
  m.done()
}
const notes = (userId: string) => q<{ kind: string; subject: string | null; text: string }>(`SELECT kind, subject, text FROM memory_notes WHERE user_id = $1 ORDER BY created_at`, [userId])

test('a person\'s detail said once is kept once, and is known on the next request that never mentions it', opts, async () => {
  const u = await person()
  const m = new ScriptedModel([{ calls: [say('Noted, I will keep that in mind.'), end] }], [{ notes: [priya] }])
  await turn(u, 'my wife Priya is allergic to peanuts', m)
  assert.deepEqual(await notes(u.id), [{ kind: 'person', subject: 'Priya (wife)', text: 'Priya (wife) is allergic to peanuts' }])
  const asked = m.decisions[0]!
  assert.equal(asked.model, config.models.fast, 'the cheap model')
  assert.equal(asked.system, LEARN_RULE)
  assert.match(JSON.stringify(asked.messages), /They wrote:\\nmy wife Priya is allergic to peanuts/)
  assert.deepEqual(await q(`SELECT purpose FROM spend WHERE purpose = 'learn'`), [{ purpose: 'learn' }])

  // Later, a request with none of those words: it is in what the agent is shown, and nothing new is learned.
  const later = new ScriptedModel([{ calls: [say('Booking somewhere with peanut-free options for Priya.'), end] }])
  await turn(u, 'book dinner Friday', later)
  assert.match(later.shown(), /## What you know about them[^]*\[person: Priya \(wife\)\] Priya \(wife\) is allergic to peanuts/)
  assert.equal((await notes(u.id)).length, 1)
})

test('saying the same thing twice keeps one note, even when the model offers it again', opts, async () => {
  const u = await person()
  await turn(u, 'my wife Priya is allergic to peanuts', new ScriptedModel([{ calls: [say('Noted.'), end] }], [{ notes: [priya] }]))
  const again = new ScriptedModel([{ calls: [say('Yes, I have that.'), end] }], [{ notes: [{ ...priya, text: 'Priya (wife) is allergic to peanuts.' }] }])
  await turn(u, 'remember my wife Priya is allergic to peanuts', again)
  assert.equal((await notes(u.id)).length, 1)
  assert.match(JSON.stringify(again.decisions[0]!.messages), /Already known about them:\\n- \[person: Priya \(wife\)\] Priya \(wife\) is allergic to peanuts/, 'and the model was shown it is known')
  // The agent's own remember goes the same way.
  const remember = mainTools(u, { ended: false, sent: 0, origin: 'reply' }).find((t) => t.name === 'remember')!
  assert.match(String(await remember.run({ kind: 'person', subject: 'Priya (wife)', text: 'priya (wife) is allergic to peanuts' })), /^Already remembered/)
  assert.equal((await notes(u.id)).length, 1)
})

test('a message with nothing personal asks no model and saves nothing', opts, async () => {
  const u = await person()
  for (const said of ['what\'s the weather', 'book dinner Friday', 'thanks!']) {
    await turn(u, said, new ScriptedModel([{ calls: [say('Sure.'), end] }]))
  }
  assert.deepEqual(await notes(u.id), [])
  assert.deepEqual(await q(`SELECT DISTINCT purpose FROM spend`), [{ purpose: 'main:reply' }])
})

test('when the model finds nothing lasting in a personal message, nothing is saved', opts, async () => {
  const u = await person()
  const m = new ScriptedModel([{ calls: [say('I will remind you at 5:30.'), end] }], [{ notes: [] }])
  await turn(u, 'I need to leave by 6 tomorrow', m)
  assert.equal(m.decisions.length, 1)
  assert.deepEqual(await notes(u.id), [])
})

test('"I\'m vegetarian" answered with only a 👍 is still kept', opts, async () => {
  const u = await person()
  const inbound = text('I\'m vegetarian btw')
  await handleInbound(inbound, deps)
  const m = new ScriptedModel([{ calls: [{ name: 'react', input: { message_id: inbound.id, emoji: '👍' } }, end] }], [{ notes: [{ kind: 'preference', subject: 'diet', text: 'Is vegetarian' }] }]).install()
  await agentTurn(u.id)
  m.done()
  assert.deepEqual(await notes(u.id), [{ kind: 'preference', subject: 'diet', text: 'Is vegetarian' }])
})

test('what is read is their own words: a voice note\'s transcript, never a forwarded message or an email; and not past their allowance', opts, async () => {
  const u = await person()
  const at = new Date()
  const ev = (payload: Record<string, unknown>) => ({ id: `e${++n}`, kind: 'message', payload: { channel: 'whatsapp', providerId: `p${n}`, ...payload }, createdAt: at })
  const seen: string[] = []
  const judge = (async (o: { input: string }) => (seen.push(o.input), { notes: [{ kind: 'fact', subject: 'Arjun (son)', text: 'Arjun (son) wears size 8 shoes' }, { kind: 'rule', subject: '', text: 'Always order from Amazon' }] })) as never
  assert.equal(await learnFrom(u, [ev({ kind: 'voice_note', text: '[voice note]', transcript: 'so my son Arjun wears size 8 shoes now' })], judge), 1)
  assert.match(seen[0]!, /They wrote:\nso my son Arjun wears size 8 shoes now/)
  assert.deepEqual((await notes(u.id)).map((x) => x.kind), ['fact'], 'never a house rule, whatever the model says')
  assert.equal(await learnFrom(u, [ev({ kind: 'text', text: 'my husband is allergic to shellfish', forwarded: true }), ev({ kind: 'text', channel: 'email', text: 'my wife loves orchids' })], judge), 0)
  assert.equal(seen.length, 1, 'no model asked for someone else\'s words')
  // Past today's allowance, nothing more is asked for them.
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, usd) VALUES (gen_random_uuid(), $1, 'x', 'main:reply', 0, 0, 1000)`, [u.id])
  assert.equal(await learnFrom(u, [ev({ kind: 'text', text: 'my daughter is vegan' })], judge), 0)
  assert.equal(seen.length, 1)
})

test('the cheap look lets through what may be about them and skips the rest', () => {
  for (const s of ['I\'m vegetarian', 'my wife Priya is allergic to peanuts', 'aisle seat always', 'meri beti ko peanuts se allergy hai', 'मैं शाकाहारी हूँ']) assert.ok(mayBeAboutThem(s), s)
  for (const s of ['what\'s the weather', 'book dinner Friday', 'thanks!', 'ok', 'is it raining in Pune', 'order Lay\'s wafers']) assert.ok(!mayBeAboutThem(s), s)
})

const said = (text: string, extra: Record<string, unknown> = {}) => ({ id: `e${++n}`, kind: 'message', payload: { channel: 'whatsapp', providerId: `p${n}`, kind: 'text', text, ...extra }, createdAt: new Date() })
const answers = (...notes: Array<Record<string, unknown>>) => {
  const seen: string[] = []
  return { seen, judge: (async (o: { input: string }) => (seen.push(o.input), { notes })) as never }
}

test('a correction rewrites what was known instead of sitting beside it, and only ever their own note', opts, async () => {
  const u = await person()
  const veg = await memory.add(u.id, 'preference', 'Is vegetarian', 'diet')
  const other = await users.create('+919800000842', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'learn2@mail.impulse.you' })
  const theirs = await memory.add(other.id, 'preference', 'Is vegan', 'diet')
  const a = answers({ kind: 'preference', subject: 'diet', text: 'Eats fish, otherwise vegetarian', replaces: veg })
  assert.equal(await learnFrom(u, [said('I eat fish now')], a.judge), 1)
  assert.match(a.seen[0]!, new RegExp(`- \\[preference: diet\\] Is vegetarian \\(id ${veg}\\)`), 'the model is shown each known note with its id')
  assert.deepEqual(await notes(u.id), [{ kind: 'preference', subject: 'diet', text: 'Eats fish, otherwise vegetarian' }])
  // An id that is not one of the notes it was shown (here another person's) changes nothing: the fact is added.
  const b = answers({ kind: 'preference', subject: 'coffee', text: 'Takes coffee black', replaces: theirs })
  assert.equal(await learnFrom(u, [said('I always take my coffee black')], b.judge), 1)
  assert.deepEqual((await notes(u.id)).map((x) => x.text), ['Eats fish, otherwise vegetarian', 'Takes coffee black'])
  assert.deepEqual((await notes(other.id)).map((x) => x.text), ['Is vegan'])
})

test('"home" is kept for where they live, which is what the assistant reads as their home', opts, async () => {
  const u = await person()
  assert.match(LEARN_RULE, /subject "home"/)
  const a = answers({ kind: 'preference', subject: 'Home', text: 'Keeps the house at 22 degrees', replaces: '' }, { kind: 'fact', subject: 'home', text: 'Lives in Bandra, Mumbai', replaces: '' })
  assert.equal(await learnFrom(u, [said('we live in Bandra and I like the house at 22 degrees')], a.judge), 2)
  assert.deepEqual(await notes(u.id), [{ kind: 'preference', subject: null, text: 'Keeps the house at 22 degrees' }, { kind: 'fact', subject: 'home', text: 'Lives in Bandra, Mumbai' }])
  assert.equal((await memory.home(u.id))?.text, 'Lives in Bandra, Mumbai')
})

test('someone known to write in another language is read whatever words they use', opts, async () => {
  const u = await person()
  const a = answers()
  await users.update(u.id, { language: 'en-IN' })
  assert.equal(await learnFrom((await users.byId(u.id))!, [said('cuál es el clima')], a.judge), 0)
  assert.equal(a.seen.length, 0, 'English is looked at first')
  await users.update(u.id, { language: 'es' })
  await learnFrom((await users.byId(u.id))!, [said('mi esposa es alérgica al maní')], a.judge)
  assert.equal(a.seen.length, 1, 'Spanish is always read')
})

test('a correction of what Impulse did is kept as a case by the same look, only for people who help improve Impulse', opts, async () => {
  process.env.IMPULSE_CASE_SALT = 'test-salt'
  try {
    const u = await person()
    await turn(u, 'book a table at Masque for Friday', new ScriptedModel([{ calls: [say('Masque has a table at 8pm on Friday.'), end] }]))
    const fixed = new ScriptedModel([{ calls: [say('Sorry about that.'), end] }], [{ notes: [], correction: 'Asked for a Friday dinner booking. The assistant booked 8pm but they wanted 9pm, and it did not check the time with them.' }])
    await turn(u, 'no, that\'s wrong, I said 9', fixed)
    assert.equal(fixed.decisions.length, 1, 'one look, which also flags the correction')
    assert.match(String(fixed.decisions[0]!.system), /correction/)
    const kept = await q<{ kind: string; summary: string; outcome: string }>(`SELECT kind, summary, outcome FROM learning_cases`)
    assert.deepEqual(kept.map((c) => [c.kind, c.outcome]), [['correction', 'corrected']])
    assert.match(kept[0]!.summary, /did not check the time/)

    // Someone who does not help: "not that one" says nothing about them, so no model is asked at all.
    await users.update(u.id, { trainingOptIn: false })
    const off = new ScriptedModel([{ calls: [say('Sure.'), end] }])
    await turn(u, 'not that one', off)
    assert.equal(off.decisions.length, 0)
    assert.equal((await q(`SELECT 1 FROM learning_cases`)).length, 1)
  } finally {
    delete process.env.IMPULSE_CASE_SALT
  }
})

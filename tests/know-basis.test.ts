// How Impulse came to know each thing, carried from where it is learned to where the agent reads it: what the person
// said, what Impulse inferred from it, and what mail showed that may not be about them at all (a newsletter, a notice
// about someone else's app). The agent is shown which is which, and told to say an inference as one and to check an
// unconfirmed fact before relying on it.
import { hasDb, jsonResponse, on, opts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { memory, users } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { learnFrom, LEARN_RULE } from '../src/memory/learn.ts'
import { mainTools } from '../src/agent/tools.ts'
import { known, noteLine } from '../src/memory/recall.ts'
import { buildContext } from '../src/agent/context.ts'
import { MAIN_SYSTEM } from '../src/agent/prompts.ts'
import { READ_STEPS } from '../src/connect/read.ts'
import { readMail } from '../src/connect/readsteps.ts'

beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  process.env.IMPULSE_LEARN = '1'
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  process.env.IMPULSE_LEARN = '0'
  if (hasDb) await closeDb()
})

let n = 0
const said = (text: string) => ({ id: `kb${++n}`, kind: 'message', payload: { channel: 'whatsapp', providerId: `p${n}`, kind: 'text', text }, createdAt: new Date() })
const notes = (userId: string) => q<{ kind: string; subject: string | null; text: string; basis: string | null }>(`SELECT kind, subject, text, basis FROM memory_notes WHERE user_id = $1 ORDER BY created_at, text`, [userId])

test('what the person wrote is kept with how it is known: said, or inferred from it; a goal may be kept too', opts, async () => {
  const { u } = await person()
  const user = (await users.byId(u.id))!
  const judge = (async () => ({
    notes: [
      { kind: 'goal', subject: 'work', text: 'Wants to get more customers for their bakery', basis: 'said', replaces: '' },
      { kind: 'fact', subject: 'work', text: 'Runs a bakery', basis: 'inferred', replaces: '' },
      { kind: 'rule', subject: '', text: 'Always ask first', basis: 'said', replaces: '' },
    ],
    travel: { seat: '', meal: '', airlines: '', hotel_areas: '', loyalty: [], known_traveller_number: '', redress_number: '' },
    correction: '',
  })) as never
  assert.equal(await learnFrom(user, [said('my main thing is getting more customers for my bakery')], judge), 2)
  assert.deepEqual(await notes(u.id), [
    { kind: 'goal', subject: 'work', text: 'Wants to get more customers for their bakery', basis: 'said' },
    { kind: 'fact', subject: 'work', text: 'Runs a bakery', basis: 'inferred' },
  ])
  // The model is asked for the basis, and may now write a goal.
  assert.match(LEARN_RULE, /basis is "said"/)
  assert.match(LEARN_RULE, /"goal"/)
})

test('a note the model gives without a basis counts as said, as everything learned was before', opts, async () => {
  const { u } = await person()
  const user = (await users.byId(u.id))!
  const judge = (async () => ({ notes: [{ kind: 'preference', subject: 'diet', text: 'Is vegetarian', replaces: '' }], correction: '' })) as never
  await learnFrom(user, [said('I am vegetarian')], judge)
  assert.deepEqual((await notes(u.id)).map((x) => x.basis), ['said'])
})

test('remember and update_memory carry the basis the agent gives', opts, async () => {
  const { u } = await person()
  const user = (await users.byId(u.id))!
  const tools = mainTools(user, { ended: false, sent: 0, origin: 'reply' })
  const remember = tools.find((t) => t.name === 'remember')!
  const update = tools.find((t) => t.name === 'update_memory')!
  assert.deepEqual((remember.input_schema as { required: string[] }).required, ['kind', 'text', 'basis'])
  await remember.run({ kind: 'fact', subject: 'work', text: 'Works near the station', basis: 'inferred' })
  await remember.run({ kind: 'goal', text: 'Wants to hand off booking travel', basis: 'said' })
  await remember.run({ kind: 'fact', text: 'Has two dogs', basis: 'whatever' })
  assert.deepEqual((await notes(u.id)).map((x) => [x.text, x.basis]), [['Works near the station', 'inferred'], ['Wants to hand off booking travel', 'said'], ['Has two dogs', 'said']])
  const [near] = await q<{ id: string }>(`SELECT id FROM memory_notes WHERE user_id = $1 AND text = 'Works near the station'`, [u.id])
  await update.run({ id: near!.id, text: 'Works at the market by the station', basis: 'said' })
  assert.deepEqual((await notes(u.id)).find((x) => x.text.startsWith('Works'))!.basis, 'said')
})

test('the agent sees which notes are inferred or unconfirmed, in what it knows and in observations from mail', opts, async () => {
  const { u } = await person()
  await memory.add(u.id, 'fact', 'Lives in Lisbon', 'home', 'said')
  await memory.add(u.id, 'fact', 'Works in design', 'work', 'inferred')
  await memory.add(u.id, 'fact', 'Has a sister', undefined)
  await memory.replaceFrom(u.id, 'google:mail:me@gmail.com', [
    { kind: 'observation', subject: 'history', text: 'A mail said the Puddle Tracker app passed review on 2 Dec', basis: 'unconfirmed' },
    { kind: 'observation', subject: 'history', text: 'Flew to Porto on 3 Nov' },
  ])
  const { groups } = await known(u.id, '')
  const lines = groups.flatMap((g) => g.notes.map(noteLine)).join('\n')
  assert.match(lines, /Works in design \(inferred\) \(id /)
  assert.match(lines, /Lives in Lisbon \(id /)
  assert.match(lines, /Has a sister \(id /)
  const shown = await buildContext((await users.byId(u.id))!, [said('hi') as never])
  assert.match(shown, /A mail said the Puddle Tracker app passed review on 2 Dec \(unconfirmed\)/)
  assert.match(shown, /- Flew to Porto on 3 Nov\n/)
})

test('the main prompt says an inference as one, and checks an unconfirmed fact before relying on it', () => {
  assert.match(MAIN_SYSTEM, /\(inferred\)[^\n]*say it as one/)
  assert.match(MAIN_SYSTEM, /\(unconfirmed\)[^\n]*check it with them before you rely on it or repeat it as true/)
})

test('the mail step marks a fact unconfirmed when the mail does not clearly concern the person, and is read again for everyone', opts, async () => {
  assert.equal(READ_STEPS.mail, 2)
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  const inbox = [{ id: 'a1', subject: 'Puddle Tracker 2.0 passed App Store review', from: 'Store <no-reply@store.example>' }, { id: 'a2', subject: 'Your flight to Porto', from: 'Air <tickets@air.example>' }]
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages?', () => jsonResponse({ messages: inbox.map((m) => ({ id: m.id })) }))
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages/', (req) => {
    const m = inbox.find((x) => req.url.includes(`/messages/${x.id}?`))!
    return jsonResponse({ id: m.id, threadId: m.id, snippet: m.subject, payload: { headers: [{ name: 'Subject', value: m.subject }, { name: 'From', value: m.from }, { name: 'Date', value: 'Tue, 1 Dec 2026 10:00:00 +0000' }] } })
  })
  const m = new ScriptedModel([], [{ observations: [{ text: 'A mail said Puddle Tracker 2.0 passed App Store review on 1 Dec', about_them: false }, { text: 'Flew to Porto on 1 Dec', about_them: true }], orders: [] }]).install()
  const found = await readMail({ userId: u.id, timeZone: 'Europe/Lisbon', account: 'me@gmail.com' })
  m.done()
  assert.deepEqual(found.notes.map((x) => [x.text, x.basis ?? null]), [['A mail said Puddle Tracker 2.0 passed App Store review on 1 Dec', 'unconfirmed'], ['Flew to Porto on 1 Dec', null]])
  const system = String(m.decisions[0]!.system)
  assert.match(system, /about_them is false when the mail does not clearly concern this person/)
  assert.match(system, /someone else's product/)
})

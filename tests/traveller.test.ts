// How Impulse knows how someone travels, as Instinct does: there is no travel item in the vault. A seat, a meal,
// the airlines they like and where they like to stay are preferences it remembers like any other. A passport,
// loyalty or known traveller number is never kept: a booking looks it up in their airline account or the trip's
// email, or asks for it then.
import { base, hasDb, opts as dbOpts, person, reset, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { memory } from '../src/db/repo.ts'
import { learnFrom } from '../src/memory/learn.ts'
import { mainTools } from '../src/agent/tools.ts'
import { MAIN_SYSTEM, TASK_SYSTEM } from '../src/agent/prompts.ts'
import { seal } from '../src/vault/kms.ts'
import { travelToMemory } from '../scripts/travel-to-memory.ts'
import { uninstall } from './helpers/model.ts'
import '../src/routes.ts'

before(() => {
  process.env.IMPULSE_LEARN = '1'
})
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  await stopServer()
  if (hasDb) await closeDb()
})

let n = 0
const said = (text: string) => ({ id: `e${++n}`, kind: 'message', payload: { channel: 'whatsapp', providerId: `p${n}`, kind: 'text', text }, createdAt: new Date() }) as never

test('how they like to travel is remembered like any preference, and a number they give is kept nowhere', dbOpts, async () => {
  const { u } = await person()
  const judge = (async () => ({ notes: [{ kind: 'preference', subject: 'flights', text: 'Prefers window seats', replaces: '' }, { kind: 'preference', subject: 'flights', text: 'Their frequent flyer number with Flying Blue is 1234567', replaces: '' }] })) as never
  assert.equal(await learnFrom(u, [said('I always sit by the window, and my Flying Blue number is 1234567')], judge), 1)
  const notes = await memory.all(u.id)
  assert.deepEqual(notes.map((m) => m.text), ['Prefers window seats'])
  const [{ count }] = await q<{ count: string }>(`SELECT count(*) FROM vault_items WHERE user_id = $1`, [u.id])
  assert.equal(count, '0', 'nothing is put in the vault')
})

test('there is no travel item: the vault refuses one, and the agent has no tool or link for it', dbOpts, async () => {
  const { u, cookie } = await person()
  if (!base) await startServer()
  const r = await fetch(`${base}/api/vault`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ section: 'travel', label: 'Me', fields: { seat: 'window' } }) })
  assert.equal(r.status, 400)
  const tools = mainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' })
  assert.ok(!tools.some((t) => t.name === 'save_travel_profile'))
  const link = tools.find((t) => t.name === 'request_secure_link')!
  assert.ok(!((link.input_schema as { properties: { purpose: { enum: string[] } } }).properties.purpose.enum.includes('travel')))
  for (const prompt of [MAIN_SYSTEM, TASK_SYSTEM]) assert.doesNotMatch(prompt, /travel profile|save_travel_profile|request_secure_link travel/)
  // A booking looks a number up where it already is before asking for it.
  assert.match(TASK_SYSTEM, /their account on the airline's site or the trip's booking email/)
})

test('a travel item kept before is turned into what Impulse remembers, then removed', dbOpts, async () => {
  const { u } = await person()
  const add = async (label: string, fields: Record<string, string>, hint: string) => {
    const id = crypto.randomUUID()
    await q(`INSERT INTO vault_items (id, user_id, section, label, hint, sites, filled, sealed) VALUES ($1, $2, 'travel', $3, $4, '{}', $5, $6)`, [id, u.id, label, hint, Object.keys(fields), Buffer.from(await seal(fields, `vault:${u.id}:${id}`))])
  }
  await add('Me', { seat: 'window', meal: 'Vegetarian', airlines: 'Emirates, KLM', hotel_areas: 'near the old town', passport_number: 'Z1234567' }, 'Window seat · Vegetarian meal')
  await add('Mum', { seat: 'aisle' }, 'Aisle seat')
  assert.deepEqual(await travelToMemory({ dryRun: true }), { items: 2, notes: 5 })
  assert.equal((await memory.all(u.id)).length, 0, 'a dry run changes nothing')
  assert.deepEqual(await travelToMemory(), { items: 2, notes: 5 })
  const kept = (await memory.all(u.id)).map((m) => `${m.kind}|${m.subject}|${m.text}|${m.basis}`).sort()
  assert.deepEqual(kept, [
    'person|Mum|Mum prefers aisle seats|said',
    'preference|flights|Prefers Vegetarian meals on flights|said',
    'preference|flights|Prefers flying with Emirates, KLM|said',
    'preference|flights|Prefers window seats|said',
    'preference|stays|Likes to stay near the old town|said',
  ])
  assert.ok(!kept.join(' ').includes('Z1234567'), 'a number is not carried over')
  const [{ count }] = await q<{ count: string }>(`SELECT count(*) FROM vault_items WHERE section = 'travel'`)
  assert.equal(count, '0')
  assert.deepEqual(await travelToMemory(), { items: 0, notes: 0 }, 'a second run finds nothing')
})

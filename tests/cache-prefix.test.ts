// The prompt cache is a match on a request's opening bytes: tools, then the system prompt, then the messages.
// Anything that differs per person or per moment ahead of a cache marker makes everything after it be paid for
// again. These tests render the main agent's real requests for different people, at different times and for
// different reasons to wake, and check that what sits ahead of each marker is the same bytes.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { events, identities, users } from '../src/db/repo.ts'
import { closeDb } from '../src/db/pool.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { agentTurn } from '../src/agent/turn.ts'
import '../src/routes.ts'
import type { Inbound } from '../src/gateway/types.ts'
import { ScriptedModel, uninstall, type Request } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const wa = new FakeChannel('whatsapp')
const deps = { channel: (k: string) => (k === 'whatsapp' ? wa : undefined) }
let n = 0

before(() => setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) }))
beforeEach(async () => {
  if (!hasDb) return
  await wipe()
  process.env.IMPULSE_LIMITS = '0'
  process.env.IMPULSE_LEARN = '0'
})
afterEach(() => uninstall())
after(async () => {
  delete process.env.IMPULSE_LEARN
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person(phone: string, country: string, timeZone: string, name: string) {
  const u = await users.create(phone, { country, timeZone, status: 'active', agentEmail: `p${phone.slice(-4)}@mail.impulse.you` })
  await users.update(u.id, { name })
  await identities.upsert(u.id, 'whatsapp', phone, {})
  return u
}

/** The first request of one wake, as the model would have been sent it. Nothing is said, so the wake runs twice. */
async function wake(userId: string, at: string): Promise<Request> {
  const m = new ScriptedModel([{ calls: [{ name: 'end_turn' }] }, { calls: [{ name: 'end_turn' }] }]).install()
  await agentTurn(userId, new Date(at))
  uninstall()
  return m.requests[0]!
}

const said = (from: string, text: string) => handleInbound({ id: `in${++n}`, channel: 'whatsapp', from, threadId: from, at: new Date(), kind: 'text', text } as Inbound, deps)
const bytes = (v: unknown) => JSON.stringify(v)
const marked = (r: Request) => (r.tools ?? []).flatMap((t, i) => (t.cache_control ? [i] : []))

test('the start of the main agent request is the same bytes for everyone, so it is cached once for all', opts, async () => {
  // Two people as unlike as the tools allow: another country, time zone, name and Impulse address, one with
  // Google and Slack connected and one with nothing, woken by their own message and by a finished task.
  const a = await person('+12025550182', 'US', 'America/New_York', 'Ana Lima')
  const b = await person('+919800000001', 'IN', 'Asia/Kolkata', 'Ravi Kumar')
  await saveTokens(b.id, 'google', { access_token: 't' }, 'ravi@gmail.com')
  await saveTokens(b.id, 'slack', { access_token: 's' })
  await said('+12025550182', 'hi there')
  const first = await wake(a.id, '2026-12-01T10:00:00Z')
  await events.add(b.id, 'task_done', { taskId: 'missing', title: 'Find a hotel', result: 'Found three.' })
  const other = await wake(b.id, '2026-12-03T18:31:07Z')

  // One marker on the tools: after the last tool everyone has, at the same place for both.
  assert.equal(marked(first).length, 1)
  assert.deepEqual(marked(first), marked(other))
  const upTo = marked(first)[0]! + 1
  assert.equal(bytes(first.tools!.slice(0, upTo)), bytes(other.tools!.slice(0, upTo)), 'the tools everyone has are the same bytes for both')
  // What differs per person comes after it: B's connected accounts.
  const names = (r: Request) => r.tools!.slice(upTo).map((t) => t.name)
  assert.ok(names(other).includes('gmail_search') || names(other).some((x) => x?.startsWith('gmail')), `B's Google tools come after the marker (${names(other).join(', ')})`)
  assert.ok(!first.tools!.slice(0, upTo).some((t) => JSON.stringify(t).includes('@mail.impulse.you')), 'no Impulse address ahead of the marker')

  // The system prompt is the same bytes for both; per-person facts and the time go in the opening message.
  assert.equal(bytes(first.system), bytes(other.system))
  assert.notEqual(bytes(first.messages[0]), bytes(other.messages[0]))
  // Settings rendered ahead of the tools on some models are the same whatever woke the agent.
  assert.equal(bytes(first.thinking), bytes(other.thinking))
  assert.equal(bytes(first.output_config), bytes(other.output_config))
  assert.equal(first.model, other.model)
})

test('one person woken at different times and for different reasons gets the same tools and system prompt', opts, async () => {
  const a = await person('+12025550182', 'US', 'America/New_York', 'Ana Lima')
  await saveTokens(a.id, 'google', { access_token: 't' }, 'ana@gmail.com')
  await said('+12025550182', 'hi there')
  const reply = await wake(a.id, '2026-12-01T10:00:00Z')
  await events.add(a.id, 'timer', { kind: 'reminder', title: 'Call the bank', instructions: 'Remind them to call the bank', scheduleId: 's1' })
  const reminder = await wake(a.id, '2026-12-04T22:47:13Z')
  assert.equal(bytes(reply.tools), bytes(reminder.tools), 'tools, their own included, are the same bytes')
  assert.equal(bytes(reply.system), bytes(reminder.system))
  assert.notEqual(bytes(reply.messages[0]), bytes(reminder.messages[0]))
})

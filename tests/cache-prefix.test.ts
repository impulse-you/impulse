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
import { costOf } from '../src/agent/claude.ts'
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

test('people with the same accounts get the same tools whatever order they connected them in', opts, async () => {
  const a = await person('+12025550182', 'US', 'America/New_York', 'Ana Lima')
  const b = await person('+919800000001', 'IN', 'Asia/Kolkata', 'Ravi Kumar')
  await saveTokens(a.id, 'slack', { access_token: 's' })
  await saveTokens(a.id, 'github', { access_token: 'g' })
  await saveTokens(b.id, 'github', { access_token: 'g' })
  await saveTokens(b.id, 'slack', { access_token: 's' })
  await said('+12025550182', 'hi there')
  const first = await wake(a.id, '2026-12-01T10:00:00Z')
  await said('+919800000001', 'hello')
  const other = await wake(b.id, '2026-12-01T10:02:00Z')
  assert.equal(bytes(first.tools), bytes(other.tools))
  assert.equal(bytes(first.system), bytes(other.system))
})

test('the start of the request is kept an hour, and the growing conversation five minutes after it', opts, async () => {
  const a = await person('+12025550182', 'US', 'America/New_York', 'Ana Lima')
  await saveTokens(a.id, 'google', { access_token: 't' }, 'ana@gmail.com')
  await said('+12025550182', 'hi there')
  const r = await wake(a.id, '2026-12-01T10:00:00Z')
  const hour = { type: 'ephemeral', ttl: '1h' }
  assert.deepEqual(r.tools![marked(r)[0]!]!.cache_control, hour)
  const system = r.system as Array<{ cache_control?: unknown }>
  assert.deepEqual(system.at(-1)!.cache_control, hour)
  // The whole-request marker keeps the default five minutes: a longer-kept entry must come before shorter ones.
  assert.deepEqual(r.cache_control, { type: 'ephemeral' })
  // At most four markers in a request.
  const inMessages = JSON.stringify(r.messages).split('"cache_control"').length - 1
  assert.ok(marked(r).length + system.filter((s) => s.cache_control).length + inMessages + 1 <= 4)
})

test('a cache write kept an hour is priced at its own rate, so the ledger and allowances stay true', () => {
  const usage = { input_tokens: 100, output_tokens: 200, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 30_000 }
  // Opus 5.5: $4 input, $20 output, $0.20 cache read, $5 a 5-minute write, $8 an hour's write (per million).
  const base = (100 * 4 + 200 * 20 + 10_000 * 0.2) / 1e6
  assert.equal(costOf('claude-opus-5-5', usage).toFixed(6), (base + (30_000 * 5) / 1e6).toFixed(6))
  const hour = { ...usage, cache_creation: { ephemeral_1h_input_tokens: 20_000, ephemeral_5m_input_tokens: 10_000 } }
  assert.equal(costOf('claude-opus-5-5', hour).toFixed(6), (base + (10_000 * 5 + 20_000 * 8) / 1e6).toFixed(6))
})

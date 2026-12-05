// How soon a person sees that their WhatsApp message landed: the time from a signed webhook arriving to the
// webhook's answer, to the typing indicator, and to the first-glance reaction. Runs the real server routes and
// inbound path in one process, against a test or load database, with a stand-in fast model that answers at once
// (so only Impulse's own time is measured) and a fake WhatsApp. Never point it at production.
// Usage: GLANCE_DATABASE_URL=<.../impulse_test_x> GLANCE_RUNS=40 node --env-file=.env scripts/load/first-glance.ts
import { performance } from 'node:perf_hooks'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
const url = process.env.GLANCE_DATABASE_URL
if (!url || !/impulse_(test|load)/.test(url)) throw new Error('set GLANCE_DATABASE_URL to a test or load database')
process.env.DATABASE_URL = url
process.env.IMPULSE_TYPING_DELAY = '0'
process.env.IMPULSE_DEBOUNCE_MS = '0'
process.env.IMPULSE_LIMITS = '0'
process.env.IMPULSE_GLANCE = '1'
process.env.IMPULSE_LEARN = '0'
const runs = Number(process.env.GLANCE_RUNS ?? 40)

const { q, closeDb } = await import('../../src/db/pool.ts')
const { setModelClient } = await import('../../src/agent/claude.ts')
const { setChannels } = await import('../../src/gateway/channels.ts')
const { FakeChannel } = await import('../../src/gateway/fake.ts')
const { config } = await import('../../src/config.ts')
const { users, identities } = await import('../../src/db/repo.ts')
const { handle } = await import('../../src/server.ts')
// Loaded before the first webhook, as the server's start does (routes.ts).
await import('../../src/gateway/wire.ts')

config.whatsapp.appSecret = 'first-glance-secret'
const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
setModelClient({ messages: { create: async () => ({ content: [{ type: 'text', text: '{"reaction":"🛒","plain":"👀"}' }], stop_reason: 'end_turn', usage }) } })

const wa = new FakeChannel('whatsapp') as InstanceType<typeof FakeChannel> & { typing: (id: string) => Promise<void> }
const typedAt = new Map<string, number>()
const reactedAt = new Map<string, number>()
wa.typing = async (id) => void (typedAt.has(id) || typedAt.set(id, performance.now()))
const send = wa.send.bind(wa)
wa.send = async (threadId, m) => {
  if (m.kind === 'reaction' && !reactedAt.has(m.target)) reactedAt.set(m.target, performance.now())
  return send(threadId, m)
}
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })

const server = createServer((req, res) => void handle(req, res))
await new Promise<void>((r) => server.listen(0, r))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const phone = `+1650555${String(Math.floor(Math.random() * 10_000)).padStart(4, '0')}`
const u = await users.create(phone, { status: 'active', agentEmail: `glance${Date.now()}@mail.impulse.you` })
await identities.upsert(u.id, 'whatsapp', phone)

const answered: number[] = []
const typed: number[] = []
const reacted: number[] = []
for (let i = 0; i < runs; i++) {
  const id = `wamid.glance.${Date.now()}.${i}`
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'pn1' }, contacts: [{ profile: { name: 'Load' }, wa_id: phone.slice(1) }], messages: [{ from: phone.slice(1), id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Can you order Balaji masala wafers from Blinkit for me' } }] } }] }] })
  const sig = 'sha256=' + createHmac('sha256', config.whatsapp.appSecret).update(body).digest('hex')
  const t0 = performance.now()
  const r = await fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', body, headers: { 'x-hub-signature-256': sig } })
  await r.text()
  answered.push(performance.now() - t0)
  for (let w = 0; w < 500 && !(typedAt.has(id) && reactedAt.has(id)); w++) await new Promise((res) => setTimeout(res, 2))
  if (typedAt.has(id)) typed.push(typedAt.get(id)! - t0)
  if (reactedAt.has(id)) reacted.push(reactedAt.get(id)! - t0)
  // Each message on its own, as a person types them: the measure is one message's path, not a queue.
  await new Promise((res) => setTimeout(res, 150))
}
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * p))]!.toFixed(1) : null
}
const sum = (xs: number[]) => ({ n: xs.length, p50: pct(xs, 0.5), p95: pct(xs, 0.95), max: xs.length ? +Math.max(...xs).toFixed(1) : null })
console.log(JSON.stringify({ runs, webhook_answer_ms: sum(answered), typing_ms: sum(typed), glance_reaction_ms: sum(reacted) }))
server.close()
await q(`DELETE FROM users WHERE id = $1`, [u.id]).catch(() => {})
await closeDb()
process.exit(0)

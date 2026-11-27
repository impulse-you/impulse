// Live check of steering: a correction arrives while the agent is working on the first message.
// Usage: node --env-file=.env scripts/steer-check.ts   (a few cents)
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { events, identities, users } from '../src/db/repo.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { runAgent } from '../src/agent/claude.ts'
import { closeDb, q } from '../src/db/pool.ts'

const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
await wipe()
const phone = '+12025550190'
const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'steer2@mail.impulse.you' })
await users.update(u.id, { name: 'Sam' })
await identities.upsert(u.id, 'whatsapp', phone)
await users.touch(u.id, 'user') // as if they just wrote: WhatsApp only allows replies within 24 hours of their last message
await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Hi Sam, what can I take off your plate?', '{"origin":"reply"}', now() - interval '5 minutes')`, [u.id])
await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'w1', kind: 'text', text: 'Remind me tomorrow at 9am to call the dentist' })
let held = 0
const r = await agentTurn(u.id, new Date(), (async (o: Parameters<typeof runAgent>[0]) => {
  // The correction lands after the turn began, before the agent replies.
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'w2', kind: 'text', text: 'Actually make it 10am, not 9' })
  const inner = o.interject!
  const tools = o.tools.map((t) => ({ ...t, run: async (i: Record<string, unknown>) => { console.log(`  tool ${t.name} ${JSON.stringify(i).slice(0, 140)}`); return t.run(i) } }))
  return runAgent({ ...o, tools, interject: async (tool) => { const n = await inner(tool); if (n) { held++; console.log(`  held: ${tool}`) } return n } })
}) as typeof runAgent)
const said = wa.transcript(phone)
console.log(said.map((t) => `< ${t}`).join('\n'))
console.log('schedules:', (await q<{ title: string; next_run_at: Date }>(`SELECT title, next_run_at FROM schedules`)).map((s) => `${s.title} @ ${new Date(s.next_run_at).toISOString()}`))
console.log(`held back ${held}x; replies sent ${said.length}; still pending ${(await events.pending(u.id)).length}; $${r.usd.toFixed(3)}`)
await closeDb()

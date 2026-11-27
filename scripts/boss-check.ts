// Live check of how the agent treats the person it works for: it knows of a flight (as it would after
// Google is connected), so work offers should come freely, and personal questions only now and then.
// Usage: node --env-file=.env scripts/boss-check.ts ["message" ...]   (about 20 cents)
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { identities, memory, users } from '../src/db/repo.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { closeDb, q } from '../src/db/pool.ts'
import '../src/routes.ts'

const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
await wipe()
const phone = '+12025550198'
const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'boss1@mail.impulse.you' })
await users.update(u.id, { name: 'Sam' })
await identities.upsert(u.id, 'whatsapp', phone)
await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Hi Sam, what can I take off your plate?', '{"origin":"reply"}', now() - interval '2 days')`, [u.id])
await memory.add(u.id, 'fact', 'Lives in Ahmedabad, India', 'home')
// What the Google connection distils from mail and calendar.
const day = new Date(Date.now() + 2 * 86400_000).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' })
await memory.add(u.id, 'observation', `IndiGo 6E 512 Ahmedabad to Goa departs 07:40 on ${day}, PNR X7K2LP, return ${day} + 3 days. No cab or hotel booked yet.`, 'google')
const msgs = process.argv.slice(2).length ? process.argv.slice(2) : ["How's the weather in Goa?", 'What is 18% of 2400?', 'Is Zara open on Sundays?', 'Who won the last cricket world cup?', 'How long does a passport renewal take in India?', 'What time is sunset today?']
let n = 0
for (const text of msgs) {
  wa.sent.length = 0
  await handleInbound({ id: `b${++n}`, channel: 'whatsapp', from: phone, threadId: phone, at: new Date(), kind: 'text', text }, { channel: () => wa })
  await agentTurn(u.id)
  const said = wa.sent.filter((s) => s.message.kind === 'text').map((s) => (s.message as { text: string }).text).filter((t) => !/^https?:\/\/\S+$/.test(t.trim())).join(' ').replace(/\s+/g, ' ')
  const asks = said.match(/[^.!?]*\?/g)?.map((s) => s.trim()) ?? []
  console.log(`> ${text}\n  ${said.slice(0, 360)}\n  ends by asking: ${asks.join(' ') || '-'}`)
}
await closeDb()

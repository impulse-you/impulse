// Live check: "How's the weather in Ahmedabad?" when the agent (a) doesn't know where the person lives,
// (b) knows they live in Ahmedabad, (c) has only a shared location pin in Ahmedabad.
// Usage: node --env-file=.env scripts/where-check.ts   (about ten cents)
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { events, identities, memory, users } from '../src/db/repo.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { closeDb, q } from '../src/db/pool.ts'
import '../src/routes.ts'

const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
const phone = '+12025550196'
for (const mode of ['unknown', 'home', 'pin'] as const) {
  await wipe()
  wa.sent.length = 0
  const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'where1@mail.impulse.you' })
  await users.update(u.id, { name: 'Sam' })
  await identities.upsert(u.id, 'whatsapp', phone)
  await users.touch(u.id, 'user')
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Hi Sam, what can I take off your plate?', '{"origin":"reply"}', now() - interval '1 day')`, [u.id])
  if (mode === 'home') await memory.add(u.id, 'fact', 'Lives in Ahmedabad, India', 'home')
  if (mode === 'pin') await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'location', '[location]', '{"lat":23.0225,"lon":72.5714}', now() - interval '3 hours')`, [u.id])
  await events.add(u.id, 'message', { channel: 'whatsapp', providerId: `w-${mode}`, kind: 'text', text: "How's the weather in Ahmedabad?" })
  await agentTurn(u.id)
  const said = wa.transcript(phone).filter((t) => !/^https?:\/\/\S+$/.test(t.trim())).join(' ').replace(/\s+/g, ' ')
  const asked = said.match(/[^.!?]*\?/g)?.map((s) => s.trim()) ?? []
  const noted = (await q<{ text: string }>(`SELECT text FROM memory_notes WHERE lower(subject) = 'home'`)).map((r) => r.text)
  console.log(`== ${mode}\n  question: ${asked.join(' ') || '(none)'}\n  wrongly asks if headed there: ${/head(ed|ing) there|going there|travel(l)?ing there|visiting/i.test(asked.join(' ')) && mode !== 'unknown' ? 'YES' : 'no'}${noted.length ? `\n  home on record: ${noted.join('; ')}` : ''}`)
}
await closeDb()

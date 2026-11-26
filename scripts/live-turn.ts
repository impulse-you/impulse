// Live check of the main agent: real Claude, fake channel, test database.
// Usage: node --env-file=.env scripts/live-turn.ts "message" ["message" ...]
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { identities, users } from '../src/db/repo.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { closeDb, q } from '../src/db/pool.ts'

const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
await wipe()
const phone = '+12025550140'
const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'live42@mail.impulse.you' })
await users.update(u.id, { name: 'Test User' })
await identities.upsert(u.id, 'whatsapp', phone)
let n = 0
for (const text of process.argv.slice(2)) {
  console.log(`\n> ${text}`)
  await handleInbound({ id: `live${++n}`, channel: 'whatsapp', from: phone, threadId: phone, at: new Date(), kind: 'text', text }, { channel: () => wa })
  const t0 = Date.now()
  const r = await agentTurn(u.id)
  for (const s of wa.sent.splice(0)) console.log(`< ${(s.message.kind === "text" ? s.message.text : s.message.kind === "reaction" ? `[react ${s.message.emoji}]` : s.message.kind).replace(/\n/g, "\n  ")}`)
  console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)}s, $${r.usd.toFixed(4)})`)
}
console.log('\nschedules:', await q(`SELECT kind, title, cron, next_run_at FROM schedules`))
console.log('tasks:', await q(`SELECT title, instructions FROM tasks`))
console.log('memory:', await q(`SELECT kind, subject, text FROM memory_notes`))
await closeDb()

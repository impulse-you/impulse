// Live check of a task: real Claude, the user's real E2B browser, test database.
// Usage: node --env-file=.env scripts/live-task.ts "instructions" [country]
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { events, identities, tasks, users } from '../src/db/repo.ts'
import { runTask } from '../src/agent/task.ts'
import { closeDb, q } from '../src/db/pool.ts'

const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
await wipe()
const country = process.argv[3] ?? 'IN'
const phone = '+919800000043'
const u = await users.create(phone, { country, timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'live43@mail.impulse.you' })
await users.update(u.id, { name: 'Test User' })
await identities.upsert(u.id, 'whatsapp', phone)
const t = await tasks.create(u.id, 'Live check', null, 'whatsapp', process.argv[2]!)
const t0 = Date.now()
await runTask({ id: 'j1', kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
const done = await tasks.byId(t.id)
console.log(`status: ${done!.status} (${((Date.now() - t0) / 1000).toFixed(0)}s)\nresult: ${done!.result}\nnotes: ${done!.notes ?? ''}`)
console.log('events:', (await events.pending(u.id)).map((e) => e.kind))
console.log('sent:', wa.transcript(phone))
console.log('spend:', await q(`SELECT purpose, round(sum(usd)::numeric, 4) as usd, count(*) FROM spend GROUP BY purpose`))
await closeDb()

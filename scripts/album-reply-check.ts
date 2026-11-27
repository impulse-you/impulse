// Live check: two screenshots sent earlier as a WhatsApp album, a newer unrelated exchange, then a bare
// "What is this?" (what a reply to an album looks like to us: no reply link, no file).
// Usage: node --env-file=.env scripts/album-reply-check.ts   (a few cents; uses the dev storage bucket)
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { readFileSync } from 'node:fs'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { events, identities, users } from '../src/db/repo.ts'
import { putObject, deleteObject } from '../src/storage/r2.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { closeDb, q } from '../src/db/pool.ts'
import '../src/routes.ts'

const [a, b] = process.argv.slice(2)
if (!a || !b) throw new Error('usage: album-reply-check.ts <image1> <image2>')
const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
await wipe()
const phone = '+12025550194'
const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'album3@mail.impulse.you' })
await users.update(u.id, { name: 'Sam' })
await identities.upsert(u.id, 'whatsapp', phone)
await users.touch(u.id, 'user')
const keys = [`inbound/${u.id}/one.jpeg`, `inbound/${u.id}/two.jpeg`]
await putObject(keys[0]!, readFileSync(a), 'image/jpeg')
await putObject(keys[1]!, readFileSync(b), 'image/jpeg')
const ins = (dir: string, body: string, ago: string, meta: unknown) =>
  q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, provider_id, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', $2, 'text', $3, $4, $5, now() - $6::interval)`, [u.id, dir, body, `wamid.${Math.random().toString(36).slice(2)}`, JSON.stringify(meta), ago])
await ins('in', '', '2 hours', { attachments: [{ url: `r2:${keys[0]}`, mime: 'image/jpeg', name: 'one.jpeg' }] })
await ins('in', '', '2 hours', { attachments: [{ url: `r2:${keys[1]}`, mime: 'image/jpeg', name: 'two.jpeg' }] })
await ins('out', 'Got them.', '119 minutes', { origin: 'reply' })
await ins('in', 'Remind me to call mum at 6', '30 minutes', {})
await ins('out', "Done, I'll remind you at 6.", '29 minutes', { origin: 'reply' })
await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.now', kind: 'text', text: 'What is this?' })
const r = await agentTurn(u.id)
for (const t of wa.transcript(phone)) console.log(`< ${t.replace(/\n/g, ' ')}`.slice(0, 500))
console.log(`replies ${wa.transcript(phone).length}; $${r.usd.toFixed(3)}`)
for (const k of keys) await deleteObject(k)
await closeDb()

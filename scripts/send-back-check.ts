// Live check: the person sends two screenshots, then asks for them back; the agent should send the
// files themselves. Also checks another person's file is refused. Uses the dev storage bucket.
// Usage: node --env-file=.env scripts/send-back-check.ts   (a few cents)
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { events, identities, messages, users } from '../src/db/repo.ts'
import { putObject, deleteObject } from '../src/storage/r2.ts'
import { agentTurn, allMainTools } from '../src/agent/turn.ts'
import { closeDb, q } from '../src/db/pool.ts'

const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
await wipe()
const phone = '+12025550191'
const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'sendback1@mail.impulse.you' })
await users.update(u.id, { name: 'Sam' })
await identities.upsert(u.id, 'whatsapp', phone)
await users.touch(u.id, 'user')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const keys = [`inbound/${u.id}/shot-a.png`, `inbound/${u.id}/shot-b.png`]
for (const k of keys) await putObject(k, png, 'image/png')
await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, provider_id, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'text', 'These are screenshots.', 'wamid.S1', $2, now() - interval '3 minutes')`, [u.id, JSON.stringify({ attachments: [{ url: `r2:${keys[0]}`, mime: 'image/png', name: 'chat-1.png' }] })])
await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, provider_id, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'in', 'text', '', 'wamid.S2', $2, now() - interval '3 minutes' + interval '1 second')`, [u.id, JSON.stringify({ attachments: [{ url: `r2:${keys[1]}`, mime: 'image/png', name: 'chat-2.png' }] })])
await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Got them, two screenshots of your chat with Instinct AI.', '{"origin":"reply"}', now() - interval '2 minutes')`, [u.id])
await events.add(u.id, 'message', { channel: 'whatsapp', providerId: 'wamid.S3', kind: 'text', text: 'Please send me a message back with these screenshots' })
const r = await agentTurn(u.id)
for (const s of wa.sent) {
  const m = s.message as { kind: string; text?: string; attachments?: Array<{ url: string; mime: string; name?: string }> }
  console.log(`< ${m.kind}${m.attachments?.length ? ` [${m.attachments.map((a) => `${a.name ?? '?'} ${a.mime} ${new URL(a.url).pathname.split('/').slice(-1)[0]}`).join(', ')}]` : ''} ${m.text ?? ''}`.slice(0, 220))
}
const files = wa.sent.flatMap((s) => (s.message as { attachments?: unknown[] }).attachments ?? []).length
console.log(`${files === 2 ? '✔' : '✖'} files sent back: ${files} ($${r.usd.toFixed(3)})`)
// Another person's file must be refused.
const other = await users.create('+12025550192', { country: 'IN', timeZone: 'UTC', status: 'active', agentEmail: 'sendback2@mail.impulse.you' })
const tools = await allMainTools((await users.byId(u.id))!, { ended: false, sent: 0, origin: 'reply', userScheduled: false, links: [] } as never)
const send = tools.find((t) => t.name === 'send_image')!
const refused = await send.run({ file_ids: [`r2:inbound/${other.id}/x.png`] }).then(() => false, (e: Error) => /not one of their files/.test(e.message))
console.log(`${refused ? '✔' : '✖'} another person's file is refused`)
void messages
for (const k of keys) await deleteObject(k)
await closeDb()

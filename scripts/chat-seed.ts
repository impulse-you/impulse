// Seeds a throwaway preview database with one made-up person (Sam Rao) whose conversation has a message of every
// kind, across four apps and three days, plus a group with Ria Shah. Prints the session token, then the group's id.
// Files go to the dev bucket. Used by scripts/chat-checks.ts and scripts/a11y-check.ts (issue #242):
//
//   DATABASE_URL=<.../impulse_chat_preview> npm run db:migrate
//   DATABASE_URL=<.../impulse_chat_preview> node --env-file-if-exists=.env scripts/chat-seed.ts
//
// It refuses any database whose name does not say preview or test.
// The database's own name only: a query string (?application_name=test) must not pass for it.
const dbName = (() => { try { return decodeURIComponent(new URL(process.env.DATABASE_URL ?? '').pathname.slice(1)) } catch { return '' } })()
// A whole word of the name, so impulse_latest or contest do not pass for it (review of PR #243).
if (!/(^|[_-])(preview|test)([_-]|$)/.test(dbName)) throw new Error('chat-seed.ts only seeds a preview or test database')
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { q, closeDb } from '../src/db/pool.ts'
import { users, identities } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'
import { putObject } from '../src/storage/r2.ts'
import { exportKey } from '../src/storage/keys.ts'

const W = new URL('../web', import.meta.url).pathname
const u = await users.create('+15555550100', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'sam.preview@mail.impulse.you' })
const friend = await users.create('+15555550101', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'ria.preview@mail.impulse.you' })
await q(`UPDATE users SET name = 'Sam Rao', email = 'sam@example.com', created_at = now() - interval '10 days' WHERE id = $1`, [u.id])
await q(`UPDATE users SET name = 'Ria Shah', email = 'ria@example.com' WHERE id = $1`, [friend.id])
const token = `preview-${randomUUID()}`
await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '30 days')`, [hashToken(token), u.id])
await identities.upsert(u.id, 'whatsapp', u.phone)
await identities.upsert(u.id, 'imessage', u.phone)
await identities.upsert(u.id, 'app', u.id)

const put = async (data: Uint8Array, mime: string, ext: string) => {
  const key = `inbound/${u.id}/${randomUUID()}.${ext}`
  await putObject(key, data, mime)
  return `r2:${key}`
}
// A short tone as a voice note.
function wav(seconds: number) {
  const rate = 8000, n = rate * seconds, b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * 6000 * Math.sin((i / n) * Math.PI)), 44 + i * 2)
  return b
}
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF')
const photo = await put(readFileSync(`${W}/src/assets/install/iphone.jpg`), 'image/jpeg', 'jpg')
const photo2 = await put(readFileSync(`${W}/public/brand/invite-card.png`), 'image/png', 'png')
const photo3 = await put(readFileSync(`${W}/public/brand/page-card.png`), 'image/png', 'png')
const photo4 = await put(readFileSync(`${W}/public/brand/trusted-card.png`), 'image/png', 'png')
const video = await put(readFileSync(`${W}/src/assets/install/iphone.mp4`), 'video/mp4', 'mp4')
const doc = await put(pdf, 'application/pdf', 'pdf')
const voice = await put(wav(6), 'audio/wav', 'wav')
const voiceOut = await put(wav(9), 'audio/wav', 'wav')

let n = 0
const ago = (h: number, m = 0) => new Date(Date.now() - (h * 60 + m) * 60_000)
async function msg(o: { ch: string; dir: 'in' | 'out'; kind?: string; body?: string; meta?: Record<string, unknown>; at: Date; pid?: string; reply?: string; group?: string }) {
  const id = randomUUID()
  await q(`INSERT INTO messages (id, user_id, group_id, channel, direction, provider_id, kind, body, meta, reply_to, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, o.group ? null : u.id, o.group ?? null, o.ch, o.dir, o.pid ?? `p${++n}`, o.kind ?? 'text', o.body ?? '', JSON.stringify(o.meta ?? {}), o.reply ?? null, o.at])
  return id
}
// Two days ago, on WhatsApp.
await msg({ ch: 'whatsapp', dir: 'in', body: 'Hey! Can you find me a dentist near Indiranagar for Saturday morning?', at: ago(50), pid: 'w1', meta: { ack: '👀' } })
await msg({ ch: 'whatsapp', dir: 'out', body: 'On it. I found three with good reviews and Saturday slots. *Smile Studio* has 10:30 free. Shall I book it?', at: ago(49, 55), pid: 'w2' })
await msg({ ch: 'whatsapp', dir: 'in', kind: 'reaction', body: '👍', meta: { target: 'w2' }, at: ago(49, 50), pid: 'w3' })
await msg({ ch: 'whatsapp', dir: 'out', body: 'Booked: Smile Studio, Saturday 10:30. I added it to your calendar.', at: ago(49, 40), pid: 'w4' })
await msg({ ch: 'whatsapp', dir: 'in', kind: 'voice_note', body: '[voice note] Also remind me to pick up the dry cleaning on Friday evening', meta: { audio: { url: voice, mime: 'audio/wav' } }, at: ago(49, 30), pid: 'w5' })
await msg({ ch: 'whatsapp', dir: 'out', body: "Will do. I'll remind you on Friday at 6 pm.", at: ago(49, 29), pid: 'w6', reply: 'w5' })
// Yesterday: email, iMessage and a phone call.
await msg({ ch: 'email', dir: 'in', kind: 'email', body: 'From Sam Rao <sam@example.com>: Flight to Goa\nHere is my booking. Can you check me in when it opens and pick a window seat? Thanks!', meta: { attachments: [{ url: doc, mime: 'application/pdf', name: 'Booking-IndiGo-6E512.pdf', size: pdf.length }] }, at: ago(26) })
await msg({ ch: 'imessage', dir: 'out', body: 'Got your email. Check-in opens tomorrow at 7:40; I will do it then and pick 12A by the window.', at: ago(25, 50), pid: 'i1' })
await msg({ ch: 'imessage', dir: 'in', body: 'Perfect 🙏', at: ago(25, 45), pid: 'i2' })
await q(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, summary, started_at, ended_at) VALUES ($1,$2,'pstn','in',$3,'{"verified":true}','ended',$4,$5,$6)`, [randomUUID(), u.id, u.phone, 'Them: Hi, can you move my dentist appointment to 11?\nImpulse: Sure, I will call them and text you once it is done.\nThem: Thanks!', ago(24), ago(23, 57)])
await msg({ ch: 'imessage', dir: 'in', body: '😂😂', at: ago(23, 30), pid: 'i3' })
// Today, in the app.
await msg({ ch: 'app', dir: 'in', body: 'Here are the photos from the trip, can you make an album page?', meta: { attachments: [{ url: photo, mime: 'image/jpeg' }, { url: photo2, mime: 'image/png' }, { url: photo3, mime: 'image/png' }, { url: photo4, mime: 'image/png' }, { url: photo, mime: 'image/jpeg' }] }, at: ago(3), pid: `${u.id}:${randomUUID()}` })
await msg({ ch: 'app', dir: 'out', body: 'Here is your album: https://files.impulse.you/ab12cd34-goa-trip', meta: { preview: { url: 'https://files.impulse.you/ab12cd34-goa-trip', title: 'Goa trip, March', site: 'Impulse', description: '42 photos from four days by the sea.', image: photo2 } }, at: ago(2, 55), pid: 'a1' })
await msg({ ch: 'app', dir: 'in', body: '', meta: { attachments: [{ url: video, mime: 'video/mp4' }] }, at: ago(2, 30), pid: `${u.id}:${randomUUID()}` })
await msg({ ch: 'app', dir: 'in', kind: 'location', body: '[location 12.9716,77.6412]', meta: { lat: 12.9716, lon: 77.6412 }, at: ago(1, 10), pid: `${u.id}:${randomUUID()}` })
// Impulse speaks only when asked to (send_voice_note), so its one voice note answers a request for one.
await msg({ ch: 'app', dir: 'in', body: 'How far am I from the dentist? Tell me as a voice note, I am driving', at: ago(1, 9), pid: `${u.id}:${randomUUID()}` })
await msg({ ch: 'app', dir: 'out', kind: 'voice_note', body: 'You are about ten minutes from the dentist. Leave by 10:15 to be on time.', meta: { audio: { url: voiceOut, mime: 'audio/wav' } }, at: ago(1, 9), pid: 'a2' })
await q(`INSERT INTO calls (id, user_id, medium, direction, peer, purpose, status, started_at) VALUES ($1,$2,'pstn','out',$3,'{"person":true,"reason":"flight delayed"}','no-answer',$4)`, [randomUUID(), u.id, u.phone, ago(0, 40)])
await msg({ ch: 'app', dir: 'out', body: 'Your flight 6E512 is delayed by 45 minutes. New departure 9:25. Nothing else changes.', at: ago(0, 38), pid: 'a3' })
await msg({ ch: 'app', dir: 'in', body: 'Thanks! Can you tell Ria I will be late?', at: ago(0, 5), pid: `${u.id}:${randomUUID()}`, meta: { ack: '👍' } })
// A group.
const gid = randomUUID()
await q(`INSERT INTO groups (id, channel, external_id, name) VALUES ($1, 'app', $2, 'Goa trip')`, [gid, `g_${randomUUID().slice(0, 16)}`])
await q(`INSERT INTO group_members (group_id, external_id, user_id) VALUES ($1,$2,$2), ($1,$3,$3)`, [gid, u.id, friend.id])
await msg({ ch: 'app', dir: 'in', kind: 'member_joined', body: 'Sam created the group "Goa trip"', meta: { from: u.id }, at: ago(5), group: gid })
await msg({ ch: 'app', dir: 'in', kind: 'member_joined', body: 'Ria joined', meta: { from: friend.id }, at: ago(4, 50), group: gid })
await msg({ ch: 'app', dir: 'in', body: 'Should we do the sunset cruise on Saturday?', meta: { from: friend.id }, at: ago(4, 40), group: gid })
await msg({ ch: 'app', dir: 'out', body: 'Two options for Saturday: the 5:30 cruise from Panjim (₹1,200 each) or the 6 pm one from Candolim (₹1,500, with dinner). Want me to hold seats?', at: ago(4, 39), group: gid, pid: 'g-options' })
await msg({ ch: 'app', dir: 'in', body: 'Candolim one please!', meta: { from: u.id }, at: ago(4, 30), group: gid })
// A reply quoting Impulse, and one still unread, so quotes, names and the unread count show.
await msg({ ch: 'app', dir: 'in', body: 'Same here, Candolim works for me 🙌', meta: { from: friend.id }, at: ago(0, 3), group: gid, reply: 'g-options' })
await msg({ ch: 'app', dir: 'in', body: 'Booked the cruise, see you at 5', meta: { from: friend.id }, at: ago(0, 1), group: gid })
// A ready export, so Download my data shows its Download button and the accessibility check can open the code
// popup behind it. One fixed id per person, so a second seeding updates it rather than adding another. The stored
// file is an empty zip, so a download through the popup gets a real file.
const exportId = `seed-${u.id}`
const zip = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)])
await putObject(exportKey(u.id, exportId), zip, 'application/zip')
await q(`INSERT INTO exports (id, user_id, status, r2_key, size, created_at, ready_at, expires_at) VALUES ($1, $2, 'ready', $3, $4, now() - interval '20 minutes', now() - interval '10 minutes', now() - interval '10 minutes' + interval '7 days')
  ON CONFLICT (id) DO UPDATE SET status = 'ready', r2_key = EXCLUDED.r2_key, size = EXCLUDED.size, created_at = EXCLUDED.created_at, ready_at = EXCLUDED.ready_at, expires_at = EXCLUDED.expires_at`, [exportId, u.id, exportKey(u.id, exportId), zip.length])
console.log(token)
console.log(gid)
await closeDb()

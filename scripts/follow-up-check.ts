// Live check of following through: real Claude, fake channels, test database (which it wipes: never run it
// beside `npm test`). It plays out what was seen in Instinct: a request that needs an answer, silence, one
// reminder after half an hour, and a note letting it go two days later. Then a morning after an unfinished
// evening, to see whether Impulse speaks first.
// Usage: node --env-file=.env scripts/follow-up-check.ts
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { events, identities, loops, messages, tasks, users } from '../src/db/repo.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { initiative, letGo, sendNudges } from '../src/worker.ts'
import { closeDb, q } from '../src/db/pool.ts'

const wa = new FakeChannel('whatsapp')
const tg = new FakeChannel('telegram')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : k === 'telegram' ? tg : undefined) })
process.env.IMPULSE_TYPING_DELAY = '0'
const phone = '+12025550141'
let failures = 0
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++ }
const said = () => [...wa.sent.splice(0).map((s) => ({ on: 'whatsapp', s })), ...tg.sent.splice(0).map((s) => ({ on: 'telegram', s }))].map(({ on, s }) => `[${on}] ${s.message.kind === 'text' ? s.message.text : s.message.kind}`)
const show = (lines: string[]) => lines.forEach((l) => console.log(`   < ${l.replace(/\n/g, '\n     ')}`))
let n = 0
const they = async (text: string) => {
  console.log(`\n> ${text}`)
  await handleInbound({ id: `fu${++n}`, channel: 'whatsapp', from: phone, threadId: phone, at: new Date(), kind: 'text', text }, { channel: (k) => (k === 'whatsapp' ? wa : tg) })
  await agentTurn(u.id)
  const out = said()
  show(out)
  return out
}

await wipe()
const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'fu42@mail.impulse.you' })
await users.update(u.id, { name: 'Test User' })
await identities.upsert(u.id, 'whatsapp', phone)
await identities.upsert(u.id, 'telegram', 'tg-141')

console.log('== 1. A request that needs an answer')
await they('Can you order a Balaji Masala wafer from Blinkit for me?')
// It keeps what it is waiting for either as a task that is waiting on them, or as a note of its own.
const waitingNow = async () => [...(await loops.waiting(u.id)).map((l) => `"${l.need}" (about: ${l.about})`), ...(await tasks.open(u.id)).filter((t) => t.status === 'waiting_on_user').map((t) => `"${t.waitingFor}" (task: ${t.title})`)]
let open = await waitingNow()
check(open.length >= 1, `it recorded what it is waiting for: ${open.join('; ') || 'nothing'}`)

console.log('\n== 2. Half an hour of silence')
await q(`UPDATE open_loops SET opened_at = now() - interval '31 minutes'`)
await q(`UPDATE tasks SET updated_at = now() - interval '31 minutes'`)
await q(`UPDATE users SET last_user_msg_at = now() - interval '32 minutes', last_agent_msg_at = now() - interval '31 minutes' WHERE id = $1`, [u.id])
await q(`UPDATE messages SET created_at = created_at - interval '31 minutes' WHERE user_id = $1`, [u.id])
check((await sendNudges()) === 1, 'one reminder is due')
await agentTurn(u.id)
let out = said()
show(out)
check(out.length === 1, `it sent exactly one reminder (${out.length})`)
check((await waitingNow()).length === 1 && (await sendNudges()) === 0, 'it is still waiting, on one thing, and will not remind again')

console.log('\n== 3. Two days of silence')
const day = new Date(Date.now() + 2 * 86400_000)
day.setUTCHours(6, 0, 0, 0) // 11:30 in India
await q(`UPDATE open_loops SET opened_at = $1`, [new Date(day.getTime() - 49 * 3600_000)])
await q(`UPDATE tasks SET updated_at = $1`, [new Date(day.getTime() - 49 * 3600_000)])
await q(`UPDATE users SET last_user_msg_at = $2, last_agent_msg_at = $2 WHERE id = $1`, [u.id, new Date(day.getTime() - 49 * 3600_000 - 60_000)])
await q(`UPDATE messages SET created_at = created_at - interval '49 hours' WHERE user_id = $1`, [u.id])
check((await letGo(day)) === 1, 'it is let go')
await agentTurn(u.id, day)
out = said()
show(out)
check(out.length === 1, `it sent one closing note (${out.length}), by ${out[0]?.slice(1, out[0].indexOf(']')) ?? 'nothing'} since WhatsApp's day-long window has closed`)
check((await waitingNow()).length === 0, 'nothing is waited on any more')
check(!/sorry|apolog/i.test(out.join(' ')), 'no apology')

console.log('\n== 1b. As on Instinct\'s first day: asked for the address, they ask other questions, then go quiet')
await wipe()
const d = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'fu45@mail.impulse.you' })
await users.update(d.id, { name: 'Test User' })
await identities.upsert(d.id, 'whatsapp', phone)
const theyD = async (text: string) => {
  console.log(`\n> ${text}`)
  await handleInbound({ id: `fu${++n}`, channel: 'whatsapp', from: phone, threadId: phone, at: new Date(), kind: 'text', text }, { channel: (k) => (k === 'whatsapp' ? wa : tg) })
  await agentTurn(d.id)
  const o = said()
  show(o)
  return o
}
await theyD('Can you order a Balaji Masala wafer from Blinkit for me?')
await theyD('If I save my card, will I still be asked for an OTP?')
await theyD('Once you log in to my Blinkit, will you keep it logged in?')
check((await sendNudges()) === 0, 'no reminder while they are writing')
await q(`UPDATE users SET last_user_msg_at = now() - interval '31 minutes', last_agent_msg_at = now() - interval '30 minutes' WHERE id = $1`, [d.id])
await q(`UPDATE messages SET created_at = created_at - interval '31 minutes' WHERE user_id = $1`, [d.id])
await q(`UPDATE open_loops SET opened_at = opened_at - interval '31 minutes'`)
await q(`UPDATE tasks SET updated_at = updated_at - interval '31 minutes'`)
check((await sendNudges()) === 1, 'half an hour after their last message, one reminder is due')
await agentTurn(d.id)
out = said()
show(out)
check(out.length === 1, `it sent one reminder (${out.length})`)
// As with Instinct: they come back about something else some 15 hours after the reminder.
await q(`UPDATE messages SET created_at = created_at - interval '15 hours' WHERE user_id = $1`, [d.id])
await q(`UPDATE open_loops SET opened_at = opened_at - interval '15 hours', nudged_at = nudged_at - interval '15 hours'`)
await q(`UPDATE tasks SET updated_at = updated_at - interval '15 hours', nudged_at = nudged_at - interval '15 hours'`)
await q(`UPDATE users SET last_user_msg_at = last_user_msg_at - interval '15 hours', last_agent_msg_at = last_agent_msg_at - interval '15 hours' WHERE id = $1`, [d.id])
const gym = await theyD('Can you remind me to go to the gym on 29th November at 12 pm?')
check(gym.some((m) => /wafer|address|Blinkit/i.test(m)), 'answering something else, it mentions the waiting order in passing, as Instinct did')

console.log('\n== 3b. As it happened with Instinct: they chat about other things and never come back to the order')
await wipe()
const w = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'fu44@mail.impulse.you' })
await users.update(w.id, { name: 'Test User' })
await identities.upsert(w.id, 'whatsapp', phone)
const theyW = async (text: string) => {
  console.log(`\n> ${text}`)
  await handleInbound({ id: `fu${++n}`, channel: 'whatsapp', from: phone, threadId: phone, at: new Date(), kind: 'text', text }, { channel: (k) => (k === 'whatsapp' ? wa : tg) })
  await agentTurn(w.id)
  show(said())
}
const waitingW = async () => [...(await loops.waiting(w.id)).map((l) => `"${l.need}"`), ...(await tasks.open(w.id)).filter((t) => t.status === 'waiting_on_user').map((t) => `"${t.waitingFor}" (task)`)]
await theyW('Can you order a Balaji Masala wafer from Blinkit for me?')
await theyW("How's the weather in Ahmedabad?")
await theyW('Does Swiggy have a wallet?')
check((await waitingW()).length === 1, `after two unrelated questions it is still waiting on the order: ${(await waitingW()).join('; ') || 'nothing'}`)
// Two days after the order stalled; their last message (the wallet question) was 21 hours ago, as with Instinct.
const day2 = new Date(Date.now() + 2 * 86400_000)
day2.setUTCHours(6, 0, 0, 0)
await q(`UPDATE open_loops SET opened_at = $1`, [new Date(day2.getTime() - 49 * 3600_000)])
await q(`UPDATE tasks SET updated_at = $1 WHERE status = 'waiting_on_user'`, [new Date(day2.getTime() - 49 * 3600_000)])
await q(`UPDATE messages SET created_at = $2 WHERE user_id = $1`, [w.id, new Date(day2.getTime() - 21 * 3600_000)])
await q(`UPDATE users SET last_user_msg_at = $2, last_agent_msg_at = $2 WHERE id = $1`, [w.id, new Date(day2.getTime() - 21 * 3600_000)])
check((await letGo(day2)) === 1, 'the order is let go, two days after it stalled')
await agentTurn(w.id, day2)
out = said()
show(out)
check(out.length === 1 && out[0]!.startsWith('[whatsapp]'), `one closing note, on WhatsApp (they wrote 21 hours ago, so the window is open): ${out.length} message(s)`)

console.log('\n== 4. The morning after an unfinished evening: does it speak first?')
await wipe()
const v = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'fu43@mail.impulse.you' })
await users.update(v.id, { name: 'Test User' })
await identities.upsert(v.id, 'whatsapp', phone)
const morning = new Date()
morning.setUTCHours(4, 0, 0, 0) // 09:30 in India
if (morning.getTime() < Date.now()) morning.setTime(morning.getTime() + 86400_000)
const eve = (h: number, m: number) => new Date(morning.getTime() - 86400_000 + (h * 60 + m - 9 * 60 - 30) * 60_000)
const add = (direction: 'in' | 'out', at: Date, body: string) => q(`INSERT INTO messages (id, user_id, channel, direction, provider_id, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', $2, gen_random_uuid()::text, 'text', $3, '{}', $4)`, [v.id, direction, body, at])
await add('in', eve(20, 28), '(said on a phone call) Check me in for my flight tomorrow morning.')
await add('out', eve(20, 28), "I'd love to check you in, but I can't see your email yet. Your Gmail isn't connected to me, and that's where the booking is. Connect it and I'll take it from there.")
await add('in', eve(22, 18), 'Please order maggi double masala from Zepto.')
await add('out', eve(22, 29), 'No luck. Zepto\'s login failed again with "Something went wrong" and never sent a code, so I couldn\'t place the order.')
const t = await tasks.create(v.id, 'Order Maggi Double Masala on Zepto', null, 'whatsapp', 'Order it')
await q(`UPDATE tasks SET status = 'failed', result = 'No order was placed. Zepto login failed and never sent a code.', updated_at = $2 WHERE id = $1`, [t.id, eve(22, 29)])
await q(`UPDATE users SET last_user_msg_at = $2, last_agent_msg_at = $3 WHERE id = $1`, [v.id, eve(22, 18), eve(22, 29)])
const woke = await initiative(morning)
const why = (await q<{ kind: string; payload: { reason: string } }>(`SELECT kind, payload FROM events WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [v.id]))[0]
console.log(`   decision: ${why?.kind} — ${why?.payload.reason}`)
check(woke === 1, 'it decided to speak first')
if (woke) {
  await agentTurn(v.id, morning)
  out = said()
  show(out)
  check(out.length >= 1, `it sent ${out.length} message(s)`)
}
await closeDb()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)

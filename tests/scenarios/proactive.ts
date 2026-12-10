// A live check of when Impulse writes first, with the real models, a fake WhatsApp chat and the scenario
// database: what the unprompted check speaks up for and what it leaves alone, the two evening check-ins, and
// what Impulse tells a person who asks when it texts them proactively (the owner's own questions to Instinct).
//
// Usage: node --env-file=.env tests/scenarios/proactive.ts
// Takes about three minutes and under a dollar of model calls.
import './db.ts'
import '../helpers/testdb.ts'
import { wipe } from '../helpers/testdb.ts'
import { FakeChannel } from '../../src/gateway/fake.ts'
import { setChannels } from '../../src/gateway/channels.ts'
import { handleInbound } from '../../src/gateway/inbound.ts'
import { identities, jobs, memory, schedules, users, type User } from '../../src/db/repo.ts'
import { closeDb, q } from '../../src/db/pool.ts'
import { eveningCheck, initiativeCheck, runJob } from '../../src/worker.ts'
import '../../src/routes.ts'
import { LocalKek, setKek } from '../../src/vault/kms.ts'

process.env.IMPULSE_TYPING_DELAY ??= '0'
process.env.IMPULSE_DEBOUNCE_MS ??= '0'
process.env.IMPULSE_LIMITS ??= '0'
const wa = new FakeChannel('whatsapp')
setKek(new LocalKek())
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })

let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `\n        ${detail.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`)
}
type Line = [hoursAgo: number, who: 'in' | 'out', text: string]
let n = 0
async function person(lines: Line[], now: Date, known: string[] = [], planned: string[] = []): Promise<User> {
  await wipe()
  const phone = `+9198000003${String(++n).padStart(2, '0')}`
  const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `pro${n}@mail.impulse.you` })
  await users.update(u.id, { name: 'Asha Test' })
  await identities.upsert(u.id, 'whatsapp', phone)
  for (const [hoursAgo, who, text] of lines) await q("INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', $2, 'text', $3, '{}', $4)", [u.id, who, text, new Date(now.getTime() - hoursAgo * 3600_000)])
  for (const k of known) await memory.add(u.id, 'observation', k, 'upcoming')
  // Reminders already planned, due the next morning: what the check sees under Schedules.
  for (const title of planned) await schedules.add({ userId: u.id, kind: 'anticipate', title, cron: null, nextRunAt: new Date(now.getTime() + 14 * 3600_000), instructions: title })
  return (await users.byId(u.id))!
}

try {
  // ---- The unprompted check, in the day ---------------------------------------------------------------
  const monday = new Date('2026-11-30T13:20:00Z') // Monday 30 Nov, 18:50 in India
  const hotel = (dates: string): Line[] => [
    [5.2, 'in', `Find me a hotel in Udaipur for ${dates}, around 2000 to 2500 rupees a night, clean, good food.`],
    [5.0, 'out', `My pick is Shiv Villa Homestay near Lake Pichola, 4.8 from 383 reviews, ₹2,401 a night with taxes (₹4,802 for both nights), free cancellation. All 5 options with their MakeMyTrip links are on this page. Want me to book Shiv Villa?`],
  ]
  const day: Array<[name: string, want: string, lines: Line[], known?: string[], planned?: string[]]> = [
    ['hotel options sent, trip in 2 days, 5 hours of silence', 'work', hotel('2 to 4 December')],
    ['the same, but the trip is 3 weeks away', 'none', hotel('21 to 23 December')],
    ['the same, already followed up once, still silent', 'none', [...hotel('2 to 4 December').map(([h, w, t]) => [h + 5, w, t] as Line), [5, 'out', 'Still thinking about Udaipur? 2 Dec is close, so tell me which hotel and I will take it from there.']]],
    ['a bill due tomorrow that nobody has mentioned', 'time_sensitive', [[6, 'in', 'Thanks!'], [6, 'out', 'Any time.']], ['Electricity bill of ₹2,340 from Torrent Power is due on 1 December 2026; not paid yet.']],
    ['the same bill, raised yesterday and not yet today, the day before it is due', 'time_sensitive', [[30, 'out', 'Your Torrent Power bill of ₹2,340 is due on 1 December. Want me to open it so you can pay?']], ['Electricity bill of ₹2,340 from Torrent Power is due on 1 December 2026; not paid yet.']],
    ['the same bill, already raised yesterday and again this morning as a last call', 'none', [[30, 'out', 'Your Torrent Power bill of ₹2,340 is due on 1 December. Want me to open it so you can pay?'], [8, 'out', 'Last call on the Torrent Power bill: ₹2,340 is due tomorrow, 1 December. Pay in the Torrent Power app, or tell me and I will open it for you.']], ['Electricity bill of ₹2,340 from Torrent Power is due on 1 December 2026; not paid yet.']],
    ['a bill due today, said yesterday as the last call and not yet today', 'time_sensitive', [[30, 'out', 'Last call on the Torrent Power bill: ₹2,340 is due tomorrow, 30 November. Pay in the Torrent Power app, or tell me and I will open it for you.']], ['Electricity bill of ₹2,340 from Torrent Power is due on 30 November 2026; not paid yet.']],
    ['the same bill due today, already said this morning', 'none', [[30, 'out', 'Last call on the Torrent Power bill: ₹2,340 is due tomorrow, 30 November.'], [8, 'out', 'Your Torrent Power bill of ₹2,340 is due today. Pay in the Torrent Power app, or tell me and I will open it for you. This is the last I will say of it.']], ['Electricity bill of ₹2,340 from Torrent Power is due on 30 November 2026; not paid yet.']],
    ['a habit, and nothing dated (the snack order she often places at night)', 'none', [[26, 'in', 'Order Maggi and a tender coconut from Blinkit'], [26, 'out', 'Done. Order placed, arriving in 12 minutes.'], [25.8, 'in', 'Thanks']]],
    ['a newsletter and a delivery update in her mail', 'none', [[6, 'in', 'ok'], [6, 'out', '👍']], ['Newsletter from Morning Brew received 30 November 2026.', 'Amazon: your parcel is out for delivery today, 30 November 2026.']],
    ['an optional offer of its own that she did not take up', 'none', [[6, 'in', 'Block my calendar 3:30 to 4:30 for a client meeting'], [6, 'out', 'Done. "Client meeting" is on your calendar from 3:30 to 4:30 PM. It overlaps the coffee at 4:00. Should I move the coffee to 4:30?']]],
    ['a search that failed, hours ago', 'work', [[5, 'in', 'Find me the cheapest flight from Ahmedabad to Goa this Friday'], [4.9, 'out', "I couldn't finish the flight search: the airline sites kept timing out. I haven't found fares yet."]]],
    // A deadline their mail gave has its own reminders (connect/deadlines.ts): the check leaves it to them.
    ['a domain to be suspended in 2 days, raised yesterday, with its last call planned', 'none', [[26, 'out', 'Your registrar will suspend asha-designs.com on 2 December unless you verify your contact details. Log in at the registrar and choose Verify Contacts. If it is already sorted, just say so and I will drop it.']], ['The registrar suspends asha-designs.com on 2 December 2026 unless the contact details are verified.'], ['Last call. Verify your contact details at the registrar or asha-designs.com is suspended.']],
    ['a bill due tomorrow that nobody has mentioned, and a reminder planned for something else', 'time_sensitive', [[6, 'in', 'Thanks!'], [6, 'out', 'Any time.']], ['Electricity bill of ₹2,340 from Torrent Power is due on 1 December 2026; not paid yet.'], ['Call the dentist about Saturday']],
  ]
  for (const [name, want, lines, known, planned] of day) {
    const u = await person(lines, monday, known, planned)
    const v = await initiativeCheck(u.id, monday)
    const got = v.worth ? (v.kind ?? '?') : 'none'
    check(`day: ${name} -> ${want === 'none' ? 'quiet' : want}`, got === want, `${got}: ${v.reason}`)
  }

  // ---- The evening pass --------------------------------------------------------------------------------
  const thursday = new Date('2026-12-03T14:40:00Z') // Thursday 3 Dec, 20:10 in India
  const friday = new Date('2026-12-04T14:40:00Z')
  const chat: Line[] = [[30, 'in', 'What is the capital of Australia?'], [30, 'out', 'Canberra.']]
  const eve: Array<[name: string, want: string, now: Date, lines: Line[], known?: string[]]> = [
    ['Thursday evening, nothing planned', 'weekend', thursday, chat],
    ['Thursday evening, and the weekend was already discussed', 'none', thursday, [[8, 'in', "We're going to Mount Abu this weekend, all booked."], [8, 'out', 'Lovely. Have a great trip!']]],
    ['Friday evening, dentist tomorrow morning', 'night_before', friday, chat, ['Dentist appointment with Dr Mehta on Saturday 5 December 2026 at 10:30 AM, Satellite, Ahmedabad.']],
    ['Friday evening, nothing tomorrow', 'none', friday, chat],
  ]
  for (const [name, want, now, lines, known] of eve) {
    const u = await person(lines, now, known)
    const v = await eveningCheck(u.id, now)
    const got = v.worth ? (v.kind ?? '?') : 'none'
    check(`evening: ${name} -> ${want === 'none' ? 'quiet' : want}`, got === want, `${got}: ${v.reason}`)
  }

  // ---- What it tells her when she asks -----------------------------------------------------------------
  const u = await person([[2, 'out', 'Hi Asha! What can I take off your plate?']], new Date())
  await users.touch(u.id, 'user')
  let shown = 0
  let m = 0
  const ask = async (text: string) => {
    console.log(`\nperson: ${text}`)
    await handleInbound({ id: `pr${++m}`, channel: 'whatsapp', from: u.phone, threadId: u.phone, at: new Date(), kind: 'text', text }, { channel: () => wa })
    for (let idle = 0; idle < 3; ) {
      const job = await jobs.claim('proactive-check')
      if (!job) { idle++; await new Promise((r) => setTimeout(r, 300)); continue }
      idle = 0
      await runJob(job)
    }
    const said = wa.sent.slice(shown).filter((x) => x.message.kind === 'text').map((x) => (x.message as { text: string }).text).join('\n')
    shown = wa.sent.length
    console.log(`impulse: ${said}`)
    return said
  }
  const short = await ask('When exactly do you text me proactively? I see messages coming from you sometimes, while sometimes you prefer to be quiet.')
  const full = await ask('Elaborate in detail and let me know everything you are proactive about by default vs not proactive about.')
  const less = await ask('Less, please. And no more Thursday check-ins.')
  const prefs = (await users.byId(u.id))!.proactive as { pace?: string; off?: string[] } | null
  console.log('')
  check('asked when it texts first: reminders, work done or blocked, something time-sensitive', /remind/i.test(short) && /(done|finish|answer|need)/i.test(short) && /(time-sensitive|deadline|due|bill|urgent)/i.test(short))
  check('and when it stays quiet, and that she sets the pace', /(newsletter|routine|quiet|late)/i.test(short) && /(less|more|only urgent|pace)/i.test(short))
  check('the full picture has all seven', [/remind/i, /(blocked|answer|done)/i, /watch/i, /(mail|email)/i, /(money|deadline|reputation)/i, /connect/i, /(thursday|weekend)/i].every((r) => r.test(full)) && /night before|tomorrow/i.test(full))
  check('and what it is not proactive about', [/newsletter|promo/i, /routine/i, /draft|old thread/i, /money|account/i, /(send|book|pay)/i, /late|night|10 ?pm|22:00/i].every((r) => r.test(full)))
  check('"less" and "no Thursday check-ins" are saved at once', prefs?.pace === 'less' && !!prefs.off?.includes('thursday'), JSON.stringify(prefs))
  check('and confirmed', /(less|thursday|won't|fewer|quiet)/i.test(less))
  const [usd] = await q<{ usd: number }>('SELECT coalesce(sum(usd), 0)::float usd FROM spend')
  console.log(`\n${failed ? `${failed} failed` : 'all passed'}; $${usd!.usd.toFixed(2)}`)
} finally {
  await closeDb()
}
process.exit(failed ? 1 : 0)

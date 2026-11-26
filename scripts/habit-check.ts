// Live check of habit learning: past trips with the rides to the airport,
// then an upcoming flight. Expects a departure pattern and an offer to book
// the cab, scheduled for a useful moment before the flight. A few cents.
// Usage: node --env-file=.env scripts/habit-check.ts
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { memory, users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { anticipate, learnPatterns } from '../src/memory/patterns.ts'

await wipe()
const u = await users.create('+919800005555', { status: 'active', country: 'IN', timeZone: 'Asia/Kolkata', agentEmail: 'habit1@mail.impulse.you' })
await users.update(u.id, { name: 'Sam Test' })
for (const [date, flight, dep, ride] of [
  ['12 Sep 2026', '6E 512 Pune→Goa', '07:40', '04:55'],
  ['3 Oct 2026', 'AI 852 Pune→Delhi', '10:15', '07:30'],
  ['14 Nov 2026', '6E 6112 Pune→Bengaluru', '18:05', '15:20'],
]) {
  await memory.add(u.id, 'observation', `Flight ${flight} on ${date}, departing ${dep}`, 'google')
  await memory.add(u.id, 'observation', `Uber Premier from home to Pune airport picked up at ${ride} on ${date}`, 'google')
}
await memory.add(u.id, 'observation', 'Flight 6E 6131 Pune→Hyderabad on 2 Dec 2026, departing 08:30 (PNR K2LM9Q)', 'google')
const patterns = await learnPatterns(u.id)
console.log('patterns:', patterns.map((p) => `${p.key}: ${p.pattern}`).join(' | '))
const offers = await anticipate(u.id, new Date('2026-11-30T06:00:00Z'))
console.log('offers:', offers.map((o) => `${o.at} [${o.mode}] ${o.offer}`).join(' | '))
const s = await q<{ next_run_at: Date; title: string }>(`SELECT next_run_at, title FROM schedules WHERE kind = 'anticipate'`)
const ok = patterns.some((p) => /2 ?h(ours?)? ?45|2:45|165|two hours and 45|2¾/i.test(p.pattern)) && s.some((x) => /cab|uber|ride/i.test(x.title) && x.next_run_at < new Date('2026-12-02T03:00:00Z'))
console.log(ok ? '✔ learned the airport habit and planned a cab offer before the flight' : '✖ expected a 2h45m departure pattern and a cab offer before 08:30 on 2 Dec')
await closeDb()

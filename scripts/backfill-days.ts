// Keeps every missing day of one person's timeline (memory/day.ts), from the day they joined (or `from`) to
// yesterday in their time zone (or `to`), as the nightly job would have, then writes their profile once from it.
// Days are read one at a time, oldest first, so how they deal with Impulse builds up day by day as it would have,
// and no more than one model call is made at once. Safe to run again: a day already kept is skipped without a model
// call, and a quiet day costs none. Nothing is sent to anyone.
// Usage: node --env-file=.env scripts/backfill-days.ts <userId|phone> [from YYYY-MM-DD] [to YYYY-MM-DD]
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { localDay } from '../src/agent/policy.ts'
import { dayBefore, dayFor } from '../src/memory/day.ts'
import { writeProfile } from '../src/memory/profile.ts'

const [who, from, to] = process.argv.slice(2)
const isDay = (s: string | undefined) => !s || /^\d{4}-\d{2}-\d{2}$/.test(s)
if (!who || !isDay(from) || !isDay(to)) {
  console.error('Usage: node --env-file=.env scripts/backfill-days.ts <userId|phone> [from YYYY-MM-DD] [to YYYY-MM-DD]')
  process.exit(2)
}
/** The day after a "YYYY-MM-DD" day. */
const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10)

try {
  const user = (await users.byId(who)) ?? (await users.byPhone(who))
  if (!user) throw new Error(`No one with the id or phone ${who}.`)
  const first = from ?? localDay(user.createdAt, user.timeZone)
  const last = to ?? dayBefore(localDay(new Date(), user.timeZone))
  const started = Date.now()
  const count = { written: 0, kept: 0, quiet: 0, failed: 0 }
  for (let day = first; day <= last; day = dayAfter(day)) {
    try {
      const out = await dayFor(user.id, day, { profile: false })
      if (out.status === 'gone') throw new Error('The person was deleted.')
      count[out.status]++
      if (out.status === 'written') console.log(`${day} written${out.style ? `, ${out.style} note(s) on how they deal with Impulse` : ''}`)
    } catch (e) {
      count.failed++
      console.error(`${day} failed: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`)
    }
  }
  console.log(`Days ${first} to ${last}: ${count.written} written, ${count.kept} already kept, ${count.quiet} quiet, ${count.failed} failed.`)
  const { activeDays } = (await users.byId(user.id))!
  console.log(`Active days in the last 30: ${activeDays}.`)
  if (count.written) {
    const profile = await writeProfile(user.id)
    console.log(profile ? `Profile (${profile.length} characters):\n${profile}` : 'Nothing known yet to write a profile from.')
  }
  console.log(`Done in ${Math.round((Date.now() - started) / 1000)} s.`)
  if (count.failed) process.exitCode = 1
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e))
  process.exitCode = 1
} finally {
  await closeDb()
}

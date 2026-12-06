// Drops what the year-long read of Google accounts stored (memory/dropread.ts): its notes except those the person
// has since confirmed, the old mail history, the birthday reminders it planned, and the profile, which is written
// again from what is left. For one person, or with --all for everyone it touched, 200 people at a time. Safe to run
// again: a second run drops nothing. With --dry-run it only counts.
// Usage: node --env-file=.env scripts/drop-read-data.ts <userId|phone> | --all [--dry-run]
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { dropAllReadData, dropReadData, type Dropped } from '../src/memory/dropread.ts'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const all = args.includes('--all')
const [who] = args.filter((a) => !a.startsWith('--'))
if (!all === !who) {
  console.error('Usage: node --env-file=.env scripts/drop-read-data.ts <userId|phone> | --all [--dry-run]')
  process.exit(2)
}
const said = (d: Dropped) => {
  const kinds = Object.entries(d.notes).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'
  return `notes by kind: ${kinds}. Confirmed by the person and kept: ${d.keptSaid}. Profiles: ${d.profile}. Birthday reminders: ${d.birthdays}.`
}
try {
  const verb = dryRun ? 'Would drop' : 'Dropped'
  if (all) {
    const out = await dropAllReadData({ dryRun })
    console.log(`${verb} the read data of ${out.people} person(s). ${said(out)}`)
  } else {
    const user = (await users.byId(who!)) ?? (await users.byPhone(who!))
    if (!user) throw new Error(`No one with the id or phone ${who}.`)
    console.log(`${verb} ${said(await dropReadData(user.id, { dryRun }))}`)
  }
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e))
  process.exitCode = 1
} finally {
  await closeDb()
}

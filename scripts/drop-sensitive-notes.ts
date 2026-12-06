// Drops what was noticed in connected accounts that the sensitive-data filter now refuses (memory/dropsensitive.ts):
// a number that identifies or pays, or a health detail, in an observation. For one person, or with --all for
// everyone, 200 people at a time. Safe to run again: a second run drops nothing. With --dry-run it only counts.
// It prints counts only, never what a note said.
// Usage: node --env-file=.env scripts/drop-sensitive-notes.ts <userId|phone> | --all [--dry-run]
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { dropAllSensitiveNotes, dropSensitiveNotes } from '../src/memory/dropsensitive.ts'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const all = args.includes('--all')
const [who] = args.filter((a) => !a.startsWith('--'))
if (!all === !who) {
  console.error('Usage: node --env-file=.env scripts/drop-sensitive-notes.ts <userId|phone> | --all [--dry-run]')
  process.exit(2)
}
try {
  const verb = dryRun ? 'Would drop' : 'Dropped'
  if (all) {
    const out = await dropAllSensitiveNotes({ dryRun })
    console.log(`${verb} ${out.observations} note(s) from ${out.people} person(s).`)
  } else {
    const user = (await users.byId(who!)) ?? (await users.byPhone(who!))
    if (!user) throw new Error(`No one with the id or phone ${who}.`)
    console.log(`${verb} ${(await dropSensitiveNotes(user.id, { dryRun })).observations} note(s).`)
  }
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e))
  process.exitCode = 1
} finally {
  await closeDb()
}

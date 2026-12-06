// Writes one person's profile now (memory/profile.ts), with the main model, from everything known about them, and
// prints it. For the owner's account on a preview, or anyone whose profile should not wait for the pass. Safe to run
// again: the profile is one note, replaced. Nothing is sent to anyone.
// Usage: node --env-file=.env scripts/profile-person.ts <userId|phone>
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { writeProfile } from '../src/memory/profile.ts'

const [who] = process.argv.slice(2)
if (!who) {
  console.error('Usage: node --env-file=.env scripts/profile-person.ts <userId|phone>')
  process.exit(2)
}
try {
  const user = (await users.byId(who)) ?? (await users.byPhone(who))
  if (!user) throw new Error(`No one with the id or phone ${who}.`)
  const profile = await writeProfile(user.id)
  console.log(profile ? `Profile (${profile.length} characters):\n${profile}` : 'Nothing known yet to write a profile from.')
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e))
  process.exitCode = 1
} finally {
  await closeDb()
}

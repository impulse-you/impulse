// Reads one person's connected Google accounts now, as the first read does after connecting (connect/read.ts): for
// the owner's own account after a deploy, or anyone whose read should not wait for the first-reads pass. With steps
// named, those are read again even if current; with none, every step whose version is behind. Then habits and the
// summary are learned from it. Safe to run again: each step replaces its own notes, and nothing is sent to anyone.
// Usage: node --env-file=.env scripts/backfill-person.ts <userId|phone> [contacts calendar tasks drive sent mail]
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { readPersonNow, READ_STEPS, type ReadStep } from '../src/connect/read.ts'

const [who, ...named] = process.argv.slice(2)
if (!who) {
  console.error('Usage: node --env-file=.env scripts/backfill-person.ts <userId|phone> [step...]')
  process.exit(2)
}
const unknown = named.filter((s) => !(s in READ_STEPS))
if (unknown.length) {
  console.error(`Not a step: ${unknown.join(', ')}. The steps are ${Object.keys(READ_STEPS).join(', ')}.`)
  process.exit(2)
}
try {
  const user = (await users.byId(who)) ?? (await users.byPhone(who))
  if (!user) throw new Error(`No one with the id or phone ${who}.`)
  const started = Date.now()
  const out = await readPersonNow(user.id, named as ReadStep[])
  if (!out.accounts.length) console.log('No working Google account is connected: nothing to read.')
  for (const a of out.accounts) {
    console.log(a.account || '(account with no address)')
    for (const s of a.steps) console.log(`  ${s.step.padEnd(9)} ${s.status}${'notes' in s && s.notes !== undefined ? `, ${s.notes} notes` : ''}${'error' in s ? `: ${s.error}` : ''}`)
  }
  if (out.summary) console.log(`Summary: ${out.summary}`)
  console.log(`Done in ${Math.round((Date.now() - started) / 1000)} s.`)
  if (out.accounts.some((a) => a.steps.some((s) => s.status === 'failed'))) process.exitCode = 1
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e))
  process.exitCode = 1
} finally {
  await closeDb()
}

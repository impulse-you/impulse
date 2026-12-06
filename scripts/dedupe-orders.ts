// Merges one person's orders that the mail reads wrote more than once (orders/ledger.ts mergeDuplicates): the same
// order with no day read again, or its name cut off. The oldest row is kept at its furthest status, with what it
// lacked filled in from the rest; an order Impulse placed is never merged away. Safe to run again: a second run
// merges nothing. With --dry-run it only says what it would merge.
// Usage: node --env-file=.env scripts/dedupe-orders.ts <userId|phone> [--dry-run]
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { mergeDuplicates } from '../src/orders/ledger.ts'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const [who] = args.filter((a) => a !== '--dry-run')
if (!who) {
  console.error('Usage: node --env-file=.env scripts/dedupe-orders.ts <userId|phone> [--dry-run]')
  process.exit(2)
}
try {
  const user = (await users.byId(who)) ?? (await users.byPhone(who))
  if (!user) throw new Error(`No one with the id or phone ${who}.`)
  const out = await mergeDuplicates(user.id, { dryRun })
  console.log(`${dryRun ? 'Would merge' : 'Merged'} ${out.merged} duplicate order(s); ${out.kept} order(s) ${dryRun ? 'would be' : 'are'} left.`)
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e))
  process.exitCode = 1
} finally {
  await closeDb()
}

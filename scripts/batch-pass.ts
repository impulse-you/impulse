// Runs the batch pass once now (agent/batch.ts), as the leading copy does every five minutes: collects the
// Message Batches that have ended, queueing each answer's job once, and sends what waits in a new batch. With a
// person named, it first lists that person's calls not done. Safe to run again, and beside a running pass: a call
// is settled once whoever collects it, and a claim to send is the claimer's alone.
// It calls the real Batches API (at half price) when a call waits or a batch is open; with none, it calls nothing.
// Usage: node --env-file=.env scripts/batch-pass.ts [userId|phone]
// Every job a collected answer is handed to: a copy that runs new jobs in place (runnow.ts) runs it here.
import '../src/routes.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { batchPass, openCalls } from '../src/agent/batch.ts'
import { inlineIdle } from '../src/runnow.ts'

const [who] = process.argv.slice(2)
try {
  if (who) {
    const user = (await users.byId(who)) ?? (await users.byPhone(who))
    if (!user) throw new Error(`No one with the id or phone ${who}.`)
    const mine = await q<{ id: string; purpose: string; state: string; batch_id: string | null; error: string | null; created_at: Date }>(
      `SELECT id, purpose, state, batch_id, error, created_at FROM batch_calls WHERE user_id = $1 AND done_at IS NULL ORDER BY created_at`,
      [user.id],
    )
    if (!mine.length) console.log('No call of theirs is open.')
    for (const c of mine) console.log(`  ${c.purpose.padEnd(12)} ${c.state.padEnd(8)} ${c.batch_id ?? ''} since ${c.created_at.toISOString()}${c.error ? `, last error: ${c.error}` : ''}`)
  }
  const out = await batchPass()
  // In place, each answer's job runs after its commit with nobody waiting: the database stays open for it.
  await inlineIdle()
  const open = await openCalls()
  console.log(`Settled ${out.settled} call(s), sent ${out.sent}. ${open.count} call(s) open, the oldest for ${Math.round(open.oldestMs / 60_000)} min.`)
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e))
  process.exitCode = 1
} finally {
  await closeDb()
}

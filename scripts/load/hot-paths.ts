// Times every database query that runs per message, per job or per pass of a loop, against a database the
// size of a 10-lakh-sign-up day (seed it first). Never point this at production.
// Usage: LOAD_DATABASE_URL=<.../impulse_load> node --env-file=.env scripts/load/hot-paths.ts (seed with seed.sql first)
import { performance } from 'node:perf_hooks'
const url = process.env.LOAD_DATABASE_URL
if (!url || !/impulse_load/.test(url)) throw new Error('set LOAD_DATABASE_URL to the impulse_load database')
process.env.DATABASE_URL = url
const { q, closeDb } = await import('../../src/db/pool.ts')
const repo = await import('../../src/db/repo.ts')
const { sessionUser } = await import('../../src/web/auth.ts')
const { allow } = await import('../../src/safety/limits.ts')
const { buildContext } = await import('../../src/agent/context.ts')
const { sendNudges, letGo } = await import('../../src/worker.ts')

const rows: Array<[string, number, string]> = []
async function time(name: string, f: () => Promise<unknown>, n = 20) {
  await f() // warm
  const t: number[] = []
  let note = ''
  for (let i = 0; i < n; i++) {
    const s = performance.now()
    const r = await f()
    t.push(performance.now() - s)
    if (i === 0) note = Array.isArray(r) ? `${r.length} rows` : typeof r === 'number' ? String(r) : r && typeof r === 'object' ? 'ok' : typeof r === 'string' ? `${r.length} chars` : String(r ?? '')
  }
  t.sort((a, b) => a - b)
  rows.push([name, t[Math.floor(n / 2)]!, note])
}
const someone = () => `u${1 + Math.floor(Math.random() * 1_000_000)}`
await time('users.byId', () => repo.users.byId(someone()), 50)
await time('identities.find (who sent this webhook)', () => repo.identities.find('whatsapp', `+9${String(1 + Math.floor(Math.random() * 1e6)).padStart(11, '0')}`), 50)
await time('sessionUser (every signed-in request)', () => sessionUser('t'.repeat(40)), 50)
await time('messages.recent 40 (every turn)', () => repo.messages.recent(someone(), 40), 50)
await time('events.pending (every turn)', () => repo.events.pending(someone()), 50)
await time('limits allow (every sign-in code, API call)', () => allow(`load:${Math.random()}`, 10, 60_000), 50)
await time('buildContext (every turn)', async () => buildContext((await repo.users.byId(someone()))!, []), 10)
await time('jobs.claim (every worker, every 250 ms)', () => repo.jobs.claim('load-copy'), 30)
await time('jobs.waiting (autoscaler)', () => repo.jobs.waiting(), 10)
await time('jobs.orphanedTasks (leader, every tick)', () => repo.jobs.orphanedTasks(), 10)
await time('tasks.needingNudge (leader)', () => repo.tasks.needingNudge(30 * 60_000), 10)
await time('loops.needingNudge (leader)', () => repo.loops.needingNudge(30 * 60_000), 10)
const quietSql = `select count(*)::int n from users where status = 'active' and last_user_msg_at is not null and last_user_msg_at < now() - interval '4 hours' and coalesce(last_agent_msg_at, last_user_msg_at) < now() - interval '4 hours'`
await time('count of quiet people (initiative candidates)', async () => (await q<{ n: number }>(quietSql))[0]!.n, 3)
const cands = (await q<{ n: number }>(quietSql))[0]!.n
await time('quietUsers, one batch of 1000 (initiative)', () => repo.quietUsers(new Date(Date.now() - 4 * 3600_000), new Date(), 1000), 3)
await time('sendNudges, one pass (leader)', () => sendNudges(), 3)
const noon = new Date(); noon.setUTCHours(6, 30, 0, 0)
await time('letGo, one pass (leader)', () => letGo(new Date(noon.getTime() + 3 * 86400_000)), 3)

console.log('\nquery'.padEnd(52), 'median ms'.padStart(10), '  result')
for (const [n, ms, note] of rows) console.log(n.padEnd(51), ms.toFixed(1).padStart(10), ' ', note)
console.log(`\ninitiative would look at ${cands} quiet people, one fast-model call each, on the one leading copy`)
const [{ n: pending }] = await q<{ n: string }>(`select count(*) n from jobs where done_at is null`)
console.log(`pending jobs now: ${pending}`)
await closeDb()

// Starts Google push for one person now: a Calendar channel and a Gmail watch for each of their working Google
// accounts, pointing at --base (a preview's public address) or PUBLIC_URL, then reads each calendar and mailbox once
// so their copies are current. With --stop, stops every watch of theirs instead. Safe to run again: a live watch is
// left as it is. The watches pass tends them from then on (connect/push.ts).
// Usage: node --env-file=.env scripts/google-watch-person.ts <userId|phone> [--stop] [--base https://preview.example]
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { syncCalendarNow, unwatchPerson, watchPerson } from '../src/connect/push.ts'
import { syncMailNow } from '../src/connect/mailsync.ts'

const args = process.argv.slice(2)
const baseAt = args.indexOf('--base')
const baseUrl = baseAt >= 0 ? args[baseAt + 1] : undefined
const who = args.filter((a, i) => !a.startsWith('--') && (baseAt < 0 || i !== baseAt + 1))[0]
if (!who || (baseAt >= 0 && !baseUrl)) {
  console.error('Usage: node --env-file=.env scripts/google-watch-person.ts <userId|phone> [--stop] [--base <public url>]')
  process.exit(2)
}
try {
  const user = (await users.byId(who)) ?? (await users.byPhone(who))
  if (!user) throw new Error(`No one with the id or phone ${who}.`)
  if (args.includes('--stop')) {
    console.log(`Stopped ${await unwatchPerson(user.id)} watch(es).`)
  } else {
    const out = await watchPerson(user.id, { baseUrl })
    if (!out.length) console.log('Push is off: set GOOGLE_CALENDAR_PUSH and the GOOGLE_PUSH_* settings (docs/setup.md).')
    for (const o of out) console.log(`${o.account} ${o.kind.padEnd(8)} ${o.status}${o.error ? `: ${o.error}` : ''}`)
    const conns = await q<{ id: string; account: string }>(`SELECT id, account FROM connectors WHERE user_id = $1 AND provider = 'google' AND broken_at IS NULL ORDER BY created_at`, [user.id])
    for (const c of conns) {
      const calendar = await syncCalendarNow(c.id).catch((e: unknown) => String(e))
      const mail = await syncMailNow(c.id).catch((e: unknown) => String(e))
      console.log(`${c.account} calendar ${typeof calendar === 'string' ? calendar : calendar ? `${calendar.full ? 'full' : 'changes'}, ${calendar.changed} event(s)` : 'nothing'}; mail ${typeof mail === 'string' ? mail : mail ? `${mail.read} new, ${mail.stored} kept` : 'no watch'}`)
    }
    if (out.some((o) => o.status === 'failed')) process.exitCode = 1
  }
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e))
  process.exitCode = 1
} finally {
  await closeDb()
}

// Two made-up people for scripts/chat-checks/connect-google-step.mjs, in a throwaway preview database: one who
// has just signed up (no profile yet) and one with a profile and Google connected. Prints their sessions as
// STEP_NEW=... and STEP_GOOGLE=...; each run replaces the pair from the run before, and --remove takes them away.
//
//   DATABASE_URL=<.../impulse_chat_preview> node --env-file-if-exists=.env scripts/connect-google-seed.ts [--remove]
//
// It refuses any database whose name does not say preview or test.
const dbName = (() => { try { return decodeURIComponent(new URL(process.env.DATABASE_URL ?? '').pathname.slice(1)) } catch { return '' } })()
if (!/(^|[_-])(preview|test)([_-]|$)/.test(dbName)) throw new Error('connect-google-seed.ts only seeds a preview or test database')
import { randomUUID } from 'node:crypto'
import { q, closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'

const PHONES = ['+15555550190', '+15555550191']
// Whatever the pair left behind: their sessions, links, jobs and the Google row, then the people.
const old = (await q<{ id: string }>(`SELECT id FROM users WHERE phone = ANY($1)`, [PHONES])).map((r) => r.id)
for (const table of ['sessions', 'secure_links', 'connectors', 'jobs', 'events', 'identities']) await q(`DELETE FROM ${table} WHERE user_id = ANY($1)`, [old])
await q(`DELETE FROM users WHERE id = ANY($1)`, [old])
if (process.argv.includes('--remove')) {
  await closeDb()
  process.exit(0)
}

const session = async (userId: string) => {
  const token = `step-${randomUUID()}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), userId])
  return token
}
// Just signed up: an account and a session, no name or email yet, so the app asks for the profile first.
const fresh = await users.create(PHONES[0]!, { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: 'step.new.preview@mail.impulse.you' })
// Signed up earlier, with Google connected (the sealed tokens are never opened by the step, only the row is read).
const linked = await users.create(PHONES[1]!, { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: 'step.google.preview@mail.impulse.you' })
await q(`UPDATE users SET name = 'Ana Gomez', email = 'ana@example.com' WHERE id = $1`, [linked.id])
// The parts they allowed on Google's screen: Gmail, Calendar and Contacts, with Drive left unticked.
const G = 'https://www.googleapis.com/auth/'
await q(`INSERT INTO connectors (id, user_id, provider, account, scopes, sealed) VALUES ($1, $2, 'google', 'ana@example.com', $3::text[], '\\x00')`, [randomUUID(), linked.id, ['openid', `${G}gmail.modify`, `${G}calendar.events`, `${G}contacts.readonly`]])
console.log(`STEP_NEW=${await session(fresh.id)}`)
console.log(`STEP_GOOGLE=${await session(linked.id)}`)
await closeDb()

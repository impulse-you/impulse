// Made-up people for scripts/chat-checks/after-profile.mjs, in a throwaway preview database: five who have just
// signed up (no profile yet), one with a profile, and one with a profile and Google connected. Prints their sessions
// as PROFILE_NEW=... (the five, with commas between), PROFILE_DONE=... and PROFILE_GOOGLE=...; each run replaces the
// people from the run before, and --remove takes them away.
//
//   DATABASE_URL=<.../impulse_chat_preview> node --env-file-if-exists=.env scripts/after-profile-seed.ts [--remove]
//
// It refuses any database whose name does not say preview or test.
const dbName = (() => { try { return decodeURIComponent(new URL(process.env.DATABASE_URL ?? '').pathname.slice(1)) } catch { return '' } })()
if (!/(^|[_-])(preview|test)([_-]|$)/.test(dbName)) throw new Error('after-profile-seed.ts only seeds a preview or test database')
import { randomUUID } from 'node:crypto'
import { q, closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'

const NEW = ['+15555550190', '+15555550191', '+15555550192', '+15555550193', '+15555550194']
const DONE = '+15555550195'
const GOOGLE = '+15555550196'
// Whatever they left behind: their sessions, links, jobs and the Google row, then the people.
const old = (await q<{ id: string }>(`SELECT id FROM users WHERE phone = ANY($1)`, [[...NEW, DONE, GOOGLE]])).map((r) => r.id)
for (const table of ['sessions', 'secure_links', 'connectors', 'jobs', 'events', 'identities']) await q(`DELETE FROM ${table} WHERE user_id = ANY($1)`, [old])
await q(`DELETE FROM users WHERE id = ANY($1)`, [old])
if (process.argv.includes('--remove')) {
  await closeDb()
  process.exit(0)
}

const person = (phone: string, n: string) => users.create(phone, { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: `after.profile.${n}.preview@mail.impulse.you` })
const session = async (userId: string) => {
  const token = `profile-${randomUUID()}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), userId])
  return token
}
// Just signed up: an account and a session, no name or email yet, so the app asks for the profile first.
const fresh: string[] = []
for (const [i, phone] of NEW.entries()) fresh.push(await session((await person(phone, `new${i}`)).id))
// Signed up earlier, Google never connected.
const done = await person(DONE, 'done')
await q(`UPDATE users SET name = 'Lena Park', email = 'lena.done@example.com' WHERE id = $1`, [done.id])
// Signed up earlier, with Google connected from Settings (the sealed tokens are never opened, only the row is read).
const linked = await person(GOOGLE, 'google')
await q(`UPDATE users SET name = 'Ana Gomez', email = 'ana@example.com' WHERE id = $1`, [linked.id])
const G = 'https://www.googleapis.com/auth/'
await q(`INSERT INTO connectors (id, user_id, provider, account, scopes, sealed) VALUES ($1, $2, 'google', 'ana@example.com', $3::text[], '\\x00')`, [randomUUID(), linked.id, ['openid', `${G}gmail.modify`, `${G}calendar.events`, `${G}contacts.readonly`]])
console.log(`PROFILE_NEW=${fresh.join(',')}`)
console.log(`PROFILE_DONE=${await session(done.id)}`)
console.log(`PROFILE_GOOGLE=${await session(linked.id)}`)
await closeDb()

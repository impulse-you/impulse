// Connecting Google from Settings: Google's answer (connected or not) always comes back to Settings. The step
// after the profile once asked to come back to itself with a `back` path; it is gone, so a `back` is neither kept
// nor followed, and what Google is asked for never changes.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { handle } from '../src/server.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { hashToken } from '../src/web/tokens.ts'
import { config } from '../src/config.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { findLink } from '../src/agent/links.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const realFetch = globalThis.fetch
const google = { ...config.google }
let server: Server
let base = ''
/** What Google's token endpoint answers next; null makes it refuse the code. */
let grant: Record<string, unknown> | null = null

before(async () => {
  process.env.IMPULSE_LIMITS = '0'
  setKek(new LocalKek())
  config.google.clientId = 'test-client'
  config.google.clientSecret = 'test-secret'
  // Only Google is stood in for (its token exchange, and the address lookup that follows it). Everything else,
  // this test's own calls to the server included, goes out as normal.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url === 'https://oauth2.googleapis.com/token') {
      return grant ? Response.json(grant) : Response.json({ error: 'invalid_grant', error_description: 'Bad Request' }, { status: 400 })
    }
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ email: 'Sam@Example.com' })
    return realFetch(input, init)
  }) as typeof fetch
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  grant = { access_token: 'ya29.test', refresh_token: '1//test', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events' }
  if (hasDb) await wipe()
})
after(async () => {
  globalThis.fetch = realFetch
  Object.assign(config.google, google)
  setKek(undefined)
  server.close()
  if (hasDb) await closeDb()
})

async function person() {
  const u = await users.create('+12025550931', { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: 'cg01@mail.impulse.you' })
  await q(`UPDATE users SET name = 'Sam Rao', email = 'sam@example.com' WHERE id = $1`, [u.id])
  const token = `tok-${u.id}`
  await q(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
  return { u, cookie: `imp_s=${token}` }
}

/** Starts a connection as the page does, and returns Google's consent address it was sent to. */
async function start(cookie: string, query = '') {
  const r = await realFetch(`${base}/api/connect/google${query}`, { redirect: 'manual', headers: { cookie } })
  assert.equal(r.status, 302)
  return new URL(r.headers.get('location')!)
}
/** Google sends the person back with these, in their own browser, and the server says where they go next. */
async function callback(params: Record<string, string>, cookie: string) {
  const r = await realFetch(`${base}/api/connect/google/callback?${new URLSearchParams(params)}`, { redirect: 'manual', headers: { cookie } })
  assert.equal(r.status, 302)
  return r.headers.get('location')!
}

test('a connection from Settings is saved, and Google\'s answer goes back to Settings', opts, async () => {
  const { u, cookie } = await person()
  const to = await start(cookie)
  assert.equal(to.hostname, 'accounts.google.com')
  const state = to.searchParams.get('state')!
  assert.deepEqual((await findLink(state))?.meta, { provider: 'google' })
  assert.equal(await callback({ state, code: 'c0de' }, cookie), '/settings?connected=google')
  const [row] = await q<{ account: string }>(`SELECT account FROM connectors WHERE user_id = $1 AND provider = 'google'`, [u.id])
  assert.equal(row?.account, 'sam@example.com')
  const [job] = await q<{ kind: string }>(`SELECT kind FROM jobs WHERE user_id = $1`, [u.id])
  assert.equal(job?.kind, 'observe', 'Impulse looks at the account and says something useful')
})

test('a refusal, a spent link or a failed exchange goes back to Settings, with what happened', opts, async () => {
  const { u, cookie } = await person()
  const state = (await start(cookie)).searchParams.get('state')!
  assert.equal(await callback({ state, error: 'access_denied' }, cookie), '/settings?error=access_denied', 'they said no on Google\'s screen')
  assert.equal(await callback({ state, code: 'c0de' }, cookie), '/settings?connected=google', 'a refusal leaves the link usable for another try')
  assert.equal(await callback({ state, code: 'c0de' }, cookie), '/settings?error=expired', 'a link works once')
  assert.equal(await callback({ state: 'no-such-state', code: 'c0de' }, cookie), '/settings?error=expired')
  grant = null
  const next = (await start(cookie)).searchParams.get('state')!
  assert.equal(await callback({ state: next, code: 'bad' }, cookie), '/settings?error=connect', 'Google refused the code')
  assert.equal((await q(`SELECT 1 FROM connectors WHERE user_id = $1`, [u.id])).length, 1, 'only the one connection was saved')
})

test('a back path asked for is neither kept nor followed', opts, async () => {
  const { cookie } = await person()
  const plain = await start(cookie)
  for (const back of ['/connect-google?next=%2Fvault', '/vault', '//evil.example', 'https://evil.example']) {
    const to = await start(cookie, `?back=${encodeURIComponent(back)}`)
    const state = to.searchParams.get('state')!
    assert.deepEqual((await findLink(state))?.meta, { provider: 'google' }, `not kept: ${back}`)
    const asked = (u: URL) => [u.origin + u.pathname, ...[...u.searchParams].filter(([k]) => k !== 'state').map(([k, v]) => `${k}=${v}`).sort()]
    assert.deepEqual(asked(to), asked(plain), 'Google is asked for the same things')
    assert.equal(await callback({ state, error: 'access_denied' }, cookie), '/settings?error=access_denied', `to Settings: ${back}`)
  }
})

test('a link saved with a back path, while the step still existed, answers to Settings too', opts, async () => {
  const { u, cookie } = await person()
  for (const [token, back] of [['from-the-step', '/connect-google?next=%2Fvault'], ['off-site', '//evil.example']] as const) {
    await q(`INSERT INTO secure_links (id, user_id, purpose, meta, expires_at) VALUES ($1, $2, 'connect', $3, now() + interval '30 minutes')`, [hashToken(token), u.id, JSON.stringify({ provider: 'google', back })])
    assert.equal(await callback({ state: token, error: 'access_denied' }, cookie), '/settings?error=access_denied')
    assert.equal(await callback({ state: token, code: 'c0de' }, cookie), '/settings?connected=google')
  }
})

test("a connection made in a browser the app signed in ends on the page that sends them back to the app", opts, async () => {
  // The Android app connects an account in the phone's browser, signed in there by the app's own link as a page of
  // an hour (src/web/applink.ts). Where the answer goes is decided by that session, never by a value in the address.
  const { startPageSession } = await import('../src/web/auth.ts')
  const { u } = await person()
  const app = 'tok-the-app-itself-0123456789'
  await q(`INSERT INTO sessions (id, user_id, expires_at, method) VALUES ($1, $2, now() + interval '30 days', 'code')`, [hashToken(app), u.id])
  const page = await startPageSession(u, hashToken(app))
  assert.ok(page, 'the app opened a page')
  const cookie = `imp_s=${page}`
  const state = (await start(cookie)).searchParams.get('state')!
  assert.equal(await callback({ state, error: 'access_denied' }, cookie), '/app/done?error=access_denied', 'a refusal says so there too')
  const again = (await start(cookie, `?back=${encodeURIComponent('//evil.example')}`)).searchParams.get('state')!
  assert.equal(await callback({ state: again, code: 'c0de' }, cookie), '/app/done?connected=google', 'and no path asked for is followed')
  assert.equal((await q(`SELECT 1 FROM connectors WHERE user_id = $1`, [u.id])).length, 1)
})

// The first-run "Connect Google" step starts the same connection as Settings, and asks to come back to itself:
// the connect link keeps a same-site `back` path, and Google's answer (connected or not) is sent there. Without
// one, the answer goes to Settings exactly as before. What Google is asked for never changes.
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
import { samePath } from '../src/connect/oauth.ts'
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

test('a same-site back path is kept with the connect link, and a connection goes back there', opts, async () => {
  const { u, cookie } = await person()
  const back = '/connect-google?next=%2Fc%2Fabc%3Fsend%3D1'
  const to = await start(cookie, `?back=${encodeURIComponent(back)}`)
  assert.equal(to.hostname, 'accounts.google.com')
  const state = to.searchParams.get('state')!
  assert.deepEqual((await findLink(state))?.meta, { provider: 'google', back }, 'kept beside the provider')
  // The step's own query is kept, and Google's answer is added to it.
  assert.equal(await callback({ state, code: 'c0de' }, cookie), `${back}&connected=google`)
  const [row] = await q<{ account: string }>(`SELECT account FROM connectors WHERE user_id = $1 AND provider = 'google'`, [u.id])
  assert.equal(row?.account, 'sam@example.com', 'the account is saved as from Settings')
  const [job] = await q<{ kind: string }>(`SELECT kind FROM jobs WHERE user_id = $1`, [u.id])
  assert.equal(job?.kind, 'observe', 'Impulse still looks at the account and says something useful')
})

test('a back path with no query of its own gets one', opts, async () => {
  const { cookie } = await person()
  const state = (await start(cookie, '?back=%2Fconnect-google')).searchParams.get('state')!
  assert.equal(await callback({ state, code: 'c0de' }, cookie), '/connect-google?connected=google')
})

test('a back that could lead off the site is ignored, and the answer goes to Settings', opts, async () => {
  const { u, cookie } = await person()
  for (const bad of ['//evil.example', '/\\evil', 'https://evil.example', '/\t/evil.example', '/\n/evil.example', 'evil.example', '']) {
    const state = (await start(cookie, `?back=${encodeURIComponent(bad)}`)).searchParams.get('state')!
    assert.deepEqual((await findLink(state))?.meta, { provider: 'google' }, `not kept: ${JSON.stringify(bad)}`)
    assert.equal(await callback({ state, code: 'c0de' }, cookie), '/settings?connected=google', `to Settings: ${JSON.stringify(bad)}`)
  }
  // Checked again on the way back, in case a link was saved with one before this check existed.
  const token = 'legacy-state'
  await q(`INSERT INTO secure_links (id, user_id, purpose, meta, expires_at) VALUES ($1, $2, 'connect', $3, now() + interval '30 minutes')`, [hashToken(token), u.id, JSON.stringify({ provider: 'google', back: '//evil.example' })])
  assert.equal(await callback({ state: token, error: 'access_denied' }, cookie), '/settings?error=access_denied')
})

test('without a back, Google\'s answer goes to Settings as it always has', opts, async () => {
  const { cookie } = await person()
  const state = (await start(cookie)).searchParams.get('state')!
  assert.deepEqual((await findLink(state))?.meta, { provider: 'google' })
  assert.equal(await callback({ state, code: 'c0de' }, cookie), '/settings?connected=google')
  assert.equal(await callback({ state: 'no-such-state', code: 'c0de' }, cookie), '/settings?error=expired')
  // A failed exchange from Settings is still an error page, not a redirect.
  grant = null
  const again = (await start(cookie)).searchParams.get('state')!
  const r = await realFetch(`${base}/api/connect/google/callback?${new URLSearchParams({ state: again, code: 'bad' })}`, { redirect: 'manual', headers: { cookie } })
  assert.equal(r.status, 500)
})

test('a refusal, a spent link or a failed exchange goes back to the page that asked, with what happened', opts, async () => {
  const { u, cookie } = await person()
  const back = '/connect-google?next=%2Fvault'
  const state = (await start(cookie, `?back=${encodeURIComponent(back)}`)).searchParams.get('state')!
  assert.equal(await callback({ state, error: 'access_denied' }, cookie), `${back}&error=access_denied`, 'they said no on Google\'s screen')
  assert.equal(await callback({ state, code: 'c0de' }, cookie), `${back}&connected=google`, 'a refusal leaves the link usable for another try')
  assert.equal(await callback({ state, code: 'c0de' }, cookie), `${back}&error=expired`, 'a link works once')
  grant = null
  const next = (await start(cookie, `?back=${encodeURIComponent(back)}`)).searchParams.get('state')!
  assert.equal(await callback({ state: next, code: 'bad' }, cookie), `${back}&error=failed`, 'Google refused the code')
  assert.equal((await q(`SELECT 1 FROM connectors WHERE user_id = $1`, [u.id])).length, 1, 'only the one connection was saved')
})

test('a back path changes nothing about what Google is asked for', opts, async () => {
  const { cookie } = await person()
  const plain = await start(cookie)
  const step = await start(cookie, `?back=${encodeURIComponent('/connect-google?next=%2Fvault')}`)
  const asked = (u: URL) => [u.origin + u.pathname, ...[...u.searchParams].filter(([k]) => k !== 'state').map(([k, v]) => `${k}=${v}`).sort()]
  assert.deepEqual(asked(step), asked(plain))
  assert.ok(!step.search.includes('connect-google'), 'the back path stays on Impulse, never sent to Google')
})

test('only a path on this site passes as a back path', () => {
  assert.equal(samePath('/connect-google?next=%2Fc%2Fabc'), '/connect-google?next=%2Fc%2Fabc')
  assert.equal(samePath('/settings'), '/settings')
  for (const bad of ['//evil.example', '/\\evil', '/\\/evil', 'https://evil.example', '/\t/evil.example', '/\r\n/evil.example', 'javascript:alert(1)', '', undefined, 42, `/${'a'.repeat(2000)}`]) assert.equal(samePath(bad), undefined, JSON.stringify(bad))
})

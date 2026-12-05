// Connected accounts (R7): the OAuth flow from Settings and from a chat link, tokens sealed at rest and refreshed,
// disconnecting, what each account allows, and the read of a new account that follows. Every provider is a
// stand-in for its own address only; Google's requested permissions are not touched here.
import { api, calls, hasDb, jsonResponse, on, opts, person, reset, rows, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { jobs, memory, events, users, type Job } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { unseal } from '../src/vault/kms.ts'
import { createLink, findLink } from '../src/agent/links.ts'
import { accessToken, authorizeUrl, connected, connectedAccess, connectedAccounts, connectedProviders, connectLink, providers, redirectUri, saveTokens, servicesOf } from '../src/connect/oauth.ts'
import { catalog } from '../src/connect/catalog.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'
import { backfill, observe, observeJob, queueObservations } from '../src/connect/observe.ts'
import { allMainTools } from '../src/agent/turn.ts'
import { connectError } from '../web/src/lib/connect-error.ts'

const KEYS = ['google', 'microsoft', 'github', 'slack', 'notion', 'linear'] as const
const savedKeys = Object.fromEntries(KEYS.map((k) => [k, { ...config[k] }]))

before(async () => {
  // Every provider has app keys of its own here, whatever .env holds.
  for (const k of KEYS) Object.assign(config[k], { clientId: `${k}-client`, clientSecret: `${k}-secret` })
  await startServer()
})
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  for (const k of KEYS) Object.assign(config[k], savedKeys[k])
  await stopServer()
  if (hasDb) await closeDb()
})

const G = 'https://www.googleapis.com/auth/'
/** Google's token endpoint and who-are-you, as stand-ins. `tokens` is what the code exchange answers. */
function google(tokens: Record<string, unknown> = { access_token: 'ya29.access-1', refresh_token: '1//refresh-1', expires_in: 3599, scope: `openid ${G}gmail.modify ${G}calendar.events` }, email: string | null = 'Me@Gmail.com') {
  on('https://oauth2.googleapis.com/token', () => jsonResponse(tokens))
  on('https://openidconnect.googleapis.com/v1/userinfo', () => (email ? jsonResponse({ email }) : jsonResponse({ error: 'nope' }, 401)))
}
const tokenCalls = () => calls.filter((c) => c.url === 'https://oauth2.googleapis.com/token')
const stateOf = (location: string | null) => new URL(location!).searchParams.get('state')!
const callback = (provider: string, query: Record<string, string>, cookie?: string) => api(`/api/connect/${provider}/callback?${new URLSearchParams(query)}`, cookie ? { cookie } : {})
const connectorRow = async (userId: string, provider = 'google') => (await q<{ account: string; scopes: string[]; sealed: Buffer }>(`SELECT account, scopes, sealed FROM connectors WHERE user_id = $1 AND provider = $2 ORDER BY created_at`, [userId, provider]))

// ---- Starting ---------------------------------------------------------------------------------------------

test('Connect in Settings sends the signed-in person to the provider with a fresh one-time state', opts, async () => {
  const a = await person()
  assert.deepEqual([(await api('/api/connect/myspace', { cookie: a.cookie })).status], [404])
  const anon = await api('/api/connect/google')
  assert.deepEqual([anon.status, anon.location], [302, '/signin?next=%2Fapi%2Fconnect%2Fgoogle'])
  const r = await api('/api/connect/google', { cookie: a.cookie })
  assert.equal(r.status, 302)
  const to = new URL(r.location!)
  assert.equal(`${to.origin}${to.pathname}`, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.deepEqual([to.searchParams.get('client_id'), to.searchParams.get('response_type'), to.searchParams.get('redirect_uri')], ['google-client', 'code', redirectUri('google')])
  assert.deepEqual([to.searchParams.get('access_type'), to.searchParams.get('prompt')], ['offline', 'select_account consent'])
  assert.equal(to.searchParams.get('scope'), providers().google!.scopes.join(' '))
  const link = (await findLink(stateOf(r.location)))!
  assert.deepEqual([link.userId, link.purpose, (link.meta as { provider?: string }).provider, link.usedAt], [a.u.id, 'connect', 'google', null])
  assert.ok(link.expiresAt.getTime() - Date.now() <= 30 * 60_000 + 5000, 'it lasts half an hour')
  assert.notEqual(stateOf((await api('/api/connect/google', { cookie: a.cookie })).location), stateOf(r.location), 'a new one each time')
  // Slack takes its permissions separately and joins them with commas; Linear joins its own with commas.
  const slack = new URL((await api('/api/connect/slack', { cookie: a.cookie })).location!)
  assert.equal(slack.searchParams.get('scope'), null)
  assert.match(slack.searchParams.get('user_scope')!, /^channels:history,channels:read,chat:write/)
  assert.equal(new URL((await api('/api/connect/linear', { cookie: a.cookie })).location!).searchParams.get('scope'), 'read,write,issues:create,comments:create')
  // A provider whose app keys are missing is not available.
  config.notion.clientId = undefined
  const off = await api('/api/connect/notion', { cookie: a.cookie })
  config.notion.clientId = 'notion-client'
  assert.deepEqual([off.status, off.data.error], [503, 'Notion is not available yet.'])
  assert.throws(() => authorizeUrl({ ...providers().github!, clientId: undefined }, 's'), /GitHub is not available yet/)
})

test('a chat link connects for its owner only, works once and for a day', opts, async () => {
  const a = await person()
  const b = await person()
  const link = await connectLink(a.u.id, 'google', 'whatsapp')
  assert.match(link, new RegExp(`^${config.publicUrl.replace(/\/$/, '').replace(/[.]/g, '\\.')}/api/connect/google\\?t=[\\w-]+$`))
  const t = new URL(link).searchParams.get('t')!
  const row = (await findLink(t))!
  assert.deepEqual([row.channel, row.purpose], ['whatsapp', 'connect'])
  assert.ok(Math.abs(row.expiresAt.getTime() - (Date.now() + 24 * 3600_000)) < 60_000)
  const path = `/api/connect/google?t=${t}`
  assert.deepEqual([(await api(path)).status, (await api(path)).location], [302, `/signin?next=${encodeURIComponent(path)}`], 'signs in first')
  const theirs = await api(path, { cookie: b.cookie })
  assert.deepEqual([theirs.status, theirs.data.error], [410, 'This link has expired. Ask Impulse for a new one.'], 'someone else cannot use it')
  const mine = await api(path, { cookie: a.cookie })
  assert.equal(stateOf(mine.location), t, 'the link itself is the state')
  await q(`UPDATE secure_links SET expires_at = now() - interval '1 second'`)
  assert.equal((await api(path, { cookie: a.cookie })).status, 410, 'a day later')
  const used = new URL(await connectLink(a.u.id, 'google')).searchParams.get('t')!
  google()
  assert.equal((await callback('google', { state: used, code: 'c' }, a.cookie)).location, '/settings?connected=google')
  assert.equal((await api(`/api/connect/google?t=${used}`, { cookie: a.cookie })).status, 410, 'once used')
})

// ---- Coming back -----------------------------------------------------------------------------------------

test('coming back with a code stores the tokens sealed, names the account, reads it, and sends the person to Settings', opts, async () => {
  const a = await person()
  google()
  const state = stateOf((await api('/api/connect/google', { cookie: a.cookie })).location)
  const r = await callback('google', { state, code: 'auth-code-1' }, a.cookie)
  assert.deepEqual([r.status, r.location], [302, '/settings?connected=google'])
  // The exchange: the code, the same redirect address, and the app's own keys.
  const [exchange] = tokenCalls()
  const form = new URLSearchParams(exchange!.body)
  assert.deepEqual([form.get('grant_type'), form.get('code'), form.get('redirect_uri'), form.get('client_id'), form.get('client_secret')], ['authorization_code', 'auth-code-1', redirectUri('google'), 'google-client', 'google-secret'])
  assert.equal(calls.find((c) => c.url.startsWith('https://openidconnect'))!.headers.authorization, 'Bearer ya29.access-1')
  // At rest: sealed, never readable as written.
  const [row] = await connectorRow(a.u.id)
  assert.equal(row!.account, 'me@gmail.com')
  assert.deepEqual(row!.scopes, ['openid', `${G}gmail.modify`, `${G}calendar.events`])
  const raw = Buffer.from(row!.sealed).toString('latin1')
  for (const secret of ['ya29.access-1', '1//refresh-1']) assert.ok(!raw.includes(secret), `${secret} is not stored in the clear`)
  const open = await unseal<{ access_token: string; refresh_token: string; expires_at: number }>(row!.sealed, `connector:${a.u.id}:google`)
  assert.deepEqual([open.access_token, open.refresh_token], ['ya29.access-1', '1//refresh-1'])
  assert.ok(Math.abs(open.expires_at - (Date.now() + 3599_000)) < 60_000)
  await assert.rejects(unseal(row!.sealed, `connector:someone-else:google`), 'sealed for this person and provider only')
  // What follows: a read of that account, which tells the agent.
  const [job] = await jobs.pending(a.u.id, 'observe')
  assert.deepEqual([job!.payload.provider, job!.payload.announce, job!.payload.account], ['google', true, 'me@gmail.com'])
  assert.equal(await accessToken(a.u.id, 'google'), 'ya29.access-1')
  // The same state again: already used.
  const again = await callback('google', { state, code: 'auth-code-2' }, a.cookie)
  assert.equal(again.location, '/settings?error=expired')
  assert.equal(tokenCalls().length, 1, 'no second exchange')
})

test('a state that is unknown, expired, for another provider or another purpose goes back with an error and stores nothing', opts, async () => {
  const a = await person()
  google()
  assert.equal((await callback('myspace', { state: 'x', code: 'c' })).status, 404)
  assert.equal((await callback('google', { code: 'c' })).location, '/settings?error=expired')
  assert.equal((await callback('google', { state: 'made-up', code: 'c' })).location, '/settings?error=expired')
  const forSlack = (await createLink(a.u.id, 'connect', { provider: 'slack' })).token
  assert.equal((await callback('google', { state: forSlack, code: 'c' })).location, '/settings?error=expired')
  const login = (await createLink(a.u.id, 'login', { provider: 'google' })).token
  assert.equal((await callback('google', { state: login, code: 'c' })).location, '/settings?error=expired')
  const old = (await createLink(a.u.id, 'connect', { provider: 'google' }, { ttlMs: -1000 })).token
  assert.equal((await callback('google', { state: old, code: 'c' })).location, '/settings?error=expired')
  assert.equal(tokenCalls().length, 0)
  assert.equal(await rows('connectors', a.u.id), 0)
  assert.equal(await rows('jobs', a.u.id), 0)
})

test('when the person says no at the provider, they are told in Settings, nothing is stored, and the link still works', opts, async () => {
  const a = await person()
  google()
  const state = stateOf((await api('/api/connect/google', { cookie: a.cookie })).location)
  const no = await callback('google', { state, error: 'access_denied' }, a.cookie)
  assert.deepEqual([no.status, no.location], [302, '/settings?error=access_denied'])
  assert.equal(tokenCalls().length, 0)
  assert.equal(await rows('connectors', a.u.id), 0)
  assert.equal((await findLink(state))!.usedAt, null)
  assert.equal((await callback('google', { state, code: 'c' }, a.cookie)).location, '/settings?connected=google', 'they can try again with it')
})

test('a provider that will not give tokens stores nothing and reads nothing', opts, async () => {
  const a = await person()
  google({ error: 'invalid_grant', error_description: 'Bad Request' })
  const state = stateOf((await api('/api/connect/google', { cookie: a.cookie })).location)
  const r = await callback('google', { state, code: 'stale' }, a.cookie)
  assert.deepEqual([r.status, r.location], [302, '/settings?error=connect'], 'sent back to Settings, told it did not work')
  assert.equal(await rows('connectors', a.u.id), 0)
  assert.equal(await rows('jobs', a.u.id), 0)
})

test('an account that does not say who it is is still connected, with no name', opts, async () => {
  const a = await person()
  google(undefined, null)
  const state = stateOf((await api('/api/connect/google', { cookie: a.cookie })).location)
  assert.equal((await callback('google', { state, code: 'c' }, a.cookie)).location, '/settings?connected=google')
  assert.deepEqual((await connectorRow(a.u.id)).map((r) => r.account), [''])
  const [job] = await jobs.pending(a.u.id, 'observe')
  assert.equal('account' in job!.payload, false)
})

test('a connect state completes only for the person it belongs to', opts, async () => {
  const a = await person()
  const b = await person()
  google(undefined, 'b@attacker.example')
  const t = new URL(await connectLink(a.u.id, 'google')).searchParams.get('t')!
  const r = await callback('google', { state: t, code: 'b-code' }, b.cookie)
  assert.equal(r.location, '/settings?error=account')
  assert.equal((await callback('google', { state: t, code: 'b-code' })).location, '/settings?error=account', 'nor with nobody signed in')
  assert.equal(await rows('connectors', a.u.id), 0, 'nothing of b’s is attached to a')
  assert.equal(tokenCalls().length, 0, 'b’s code is never exchanged')
  // Its owner can still use it, and of two callbacks at once on one state, only one goes through.
  const both = await Promise.all([callback('google', { state: t, code: 'a-code' }, a.cookie), callback('google', { state: t, code: 'a-code' }, a.cookie)])
  assert.deepEqual(both.map((x) => x.location).sort(), ['/settings?connected=google', '/settings?error=expired'])
  assert.equal(tokenCalls().length, 1)
})

test('Settings says in one plain line why a connect came back with an error, and nothing for any other', () => {
  for (const error of ['account', 'expired', 'connect']) {
    const line = connectError(`?error=${error}`)
    assert.ok(line && /nothing was (connected|saved)/.test(line), error)
    assert.doesNotMatch(line, /[:;—]/, 'no colons, semicolons or dashes')
  }
  assert.deepEqual([connectError('?error=access_denied'), connectError('?connected=google'), connectError('')], [undefined, undefined, undefined])
  assert.equal(connectError('?error=hasOwnProperty'), undefined)
})

test('Notion is paid with the app keys as a password; Slack’s user token and its comma-separated permissions are read', opts, async () => {
  const a = await person()
  on('https://api.notion.com/v1/oauth/token', () => jsonResponse({ access_token: 'secret_notion', workspace_name: 'Home' }))
  const notion = stateOf((await api('/api/connect/notion', { cookie: a.cookie })).location)
  assert.equal((await callback('notion', { state: notion, code: 'n1' }, a.cookie)).location, '/settings?connected=notion')
  const ex = calls.find((c) => c.url === 'https://api.notion.com/v1/oauth/token')!
  assert.equal(ex.headers.authorization, `Basic ${Buffer.from('notion-client:notion-secret').toString('base64')}`)
  assert.equal(new URLSearchParams(ex.body).get('client_secret'), null, 'not in the form as well')
  on('https://slack.com/api/oauth.v2.access', () => jsonResponse({ ok: true, authed_user: { access_token: 'xoxp-1', refresh_token: 'xoxe-1', scope: 'chat:write,users:read' } }))
  const slack = stateOf((await api('/api/connect/slack', { cookie: a.cookie })).location)
  assert.equal((await callback('slack', { state: slack, code: 's1' }, a.cookie)).location, '/settings?connected=slack')
  assert.deepEqual((await connectorRow(a.u.id, 'slack'))[0]!.scopes, ['chat:write', 'users:read'])
  assert.equal(await accessToken(a.u.id, 'slack'), 'xoxp-1')
  assert.deepEqual([...await connectedProviders(a.u.id)].sort(), ['notion', 'slack'])
  assert.deepEqual((await jobs.pending(a.u.id, 'observe')).map((j) => j.payload.provider).sort(), ['notion', 'slack'])
})

// ---- Using, refreshing and disconnecting -----------------------------------------------------------------

test('an access token about to expire is refreshed, keeping the refresh token when none comes back', opts, async () => {
  const a = await person()
  const fresh = Date.now() + 3600_000
  await saveTokens(a.u.id, 'google', { access_token: 'live', refresh_token: 'r1', expires_at: fresh }, 'me@gmail.com')
  assert.equal(await accessToken(a.u.id, 'google'), 'live', 'still good: nothing asked')
  assert.equal(tokenCalls().length, 0)
  await saveTokens(a.u.id, 'google', { access_token: 'dying', refresh_token: 'r1', expires_at: Date.now() + 30_000, scope: `${G}drive` }, 'me@gmail.com')
  on('https://oauth2.googleapis.com/token', () => jsonResponse({ access_token: 'renewed', expires_in: 3600 }))
  assert.equal(await accessToken(a.u.id, 'google'), 'renewed')
  const form = new URLSearchParams(tokenCalls()[0]!.body)
  assert.deepEqual([form.get('grant_type'), form.get('refresh_token'), form.get('client_id')], ['refresh_token', 'r1', 'google-client'])
  const open = await unseal<{ access_token: string; refresh_token: string; scope: string }>((await connectorRow(a.u.id))[0]!.sealed, `connector:${a.u.id}:google`)
  assert.deepEqual([open.access_token, open.refresh_token, open.scope], ['renewed', 'r1', `${G}drive`])
  assert.equal(await accessToken(a.u.id, 'google'), 'renewed', 'and used from then on')
  assert.equal(tokenCalls().length, 1)
  // A new refresh token replaces the old one.
  await saveTokens(a.u.id, 'google', { access_token: 'x', refresh_token: 'r1', expires_at: Date.now() - 1 }, 'me@gmail.com')
  on('https://oauth2.googleapis.com/token', () => jsonResponse({ access_token: 'y', refresh_token: 'r2', expires_in: 3600 }))
  await accessToken(a.u.id, 'google')
  assert.equal((await unseal<{ refresh_token: string }>((await connectorRow(a.u.id))[0]!.sealed, `connector:${a.u.id}:google`)).refresh_token, 'r2')
  // Without a refresh token, the person is asked to connect again.
  await saveTokens(a.u.id, 'outlook', { access_token: 'o', expires_at: Date.now() - 1 })
  await assert.rejects(accessToken(a.u.id, 'outlook'), /outlook access expired; ask the person to connect again/)
  // A refresh the provider refuses says so.
  await saveTokens(a.u.id, 'google', { access_token: 'x', refresh_token: 'revoked', expires_at: Date.now() - 1 }, 'me@gmail.com')
  on('https://oauth2.googleapis.com/token', () => jsonResponse({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400))
  await assert.rejects(accessToken(a.u.id, 'google'), /Google token: invalid_grant: me@gmail\.com no longer lets Impulse in/)
  await assert.rejects(accessToken(a.u.id, 'github'), /github is not connected\. Send the person a connect link/)
  assert.equal(await connected(a.u.id, 'github'), false)
  assert.equal(await connected(a.u.id, 'google'), true)
})

test('disconnecting removes one named account, or all of a provider, of the signed-in person only', opts, async () => {
  const a = await person()
  const b = await person()
  for (const who of [a, b]) {
    await saveTokens(who.u.id, 'google', { access_token: 'p' }, 'me@gmail.com')
    await saveTokens(who.u.id, 'google', { access_token: 'w' }, 'me@work.example')
    await saveTokens(who.u.id, 'slack', { access_token: 's' })
  }
  assert.equal((await api('/api/connectors/google/disconnect', { body: {} })).status, 401)
  assert.equal((await api('/api/connectors/google/disconnect', { cookie: a.cookie, body: { account: ' ME@gmail.com ' } })).status, 200)
  assert.deepEqual((await connectedAccounts(a.u.id)).get('google'), ['me@work.example'])
  assert.equal(await accessToken(a.u.id, 'google'), 'w', 'the other account is now the main one')
  await api('/api/connectors/google/disconnect', { cookie: a.cookie, body: {} })
  assert.deepEqual([...await connectedProviders(a.u.id)], ['slack'], 'all of Google, nothing else')
  assert.deepEqual((await connectedAccounts(b.u.id)).get('google'), ['me@gmail.com', 'me@work.example'], 'someone else’s are untouched')
  assert.equal(await rows('connectors', b.u.id), 3)
})

test('what each connected account lets Impulse use, as Google reported it', opts, async () => {
  const a = await person()
  await saveTokens(a.u.id, 'google', { access_token: 'p', scope: `openid ${G}gmail.modify ${G}gmail.settings.basic ${G}drive ${G}spreadsheets` }, 'me@gmail.com')
  await saveTokens(a.u.id, 'google', { access_token: 'w', scope: `${G}calendar.readonly ${G}tasks ${G}contacts.readonly` }, 'me@work.example')
  await saveTokens(a.u.id, 'github', { access_token: 'g', scope: 'repo,read:user' }, 'asha')
  const access = await connectedAccess(a.u.id)
  assert.deepEqual(access.get('google'), { 'me@gmail.com': ['mail', 'drive', 'sheets'], 'me@work.example': ['calendar', 'tasks', 'contacts'] })
  assert.deepEqual(access.get('github'), { asha: [] })
  assert.deepEqual(servicesOf('google', ['https://mail.google.com/']), ['mail'], 'full Gmail access is mail too')
  assert.deepEqual(servicesOf('google', [`${G}documents`, `${G}presentations`]), ['docs', 'slides'])
  assert.deepEqual(servicesOf('outlook', ['Mail.ReadWrite']), [])
  assert.equal((await connectedAccess((await person()).u.id)).size, 0)
})

test('the agent sends a connect link for a provider that can be connected, and says so when one cannot', opts, async () => {
  const a = await person()
  const tool = (await allMainTools(a.u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' })).find((t) => t.name === 'connect_account')!
  const said = String(await tool.run({ provider: 'outlook' }))
  const t = /^Link \(works once, 24 hours\): \S+\/api\/connect\/outlook\?t=([\w-]+)$/.exec(said)![1]!
  const link = (await findLink(t))!
  assert.deepEqual([link.userId, link.channel, (link.meta as { provider?: string }).provider], [a.u.id, 'whatsapp', 'outlook'])
  config.linear.clientId = undefined
  try {
    assert.equal(await tool.run({ provider: 'linear' }), 'linear cannot be connected yet.')
  } finally {
    config.linear.clientId = 'linear-client'
  }
  assert.equal(await tool.run({ provider: 'myspace' }), 'myspace cannot be connected yet.')
  // Once connected, that account's tools are the agent's too.
  const before = (await allMainTools(a.u, { ended: false, sent: 0, origin: 'reply' })).map((x) => x.name)
  assert.ok(!before.includes('github_repos') && !before.includes('gmail_search'))
  await saveTokens(a.u.id, 'github', { access_token: 'g' })
  await saveTokens(a.u.id, 'google', { access_token: 'p' }, 'me@gmail.com')
  const now = (await allMainTools(a.u, { ended: false, sent: 0, origin: 'reply' })).map((x) => x.name)
  assert.ok(now.includes('github_repos') && now.includes('gmail_search') && !now.includes('slack_send'))
})

test('the catalog offers a connector only when its app keys are set', () => {
  const ids = (on: boolean) => catalog().filter((c) => c.available === on).map((c) => c.id)
  assert.ok(ids(true).includes('google') && ids(true).includes('github'))
  const was = config.github.clientId
  config.github.clientId = undefined
  try {
    assert.ok(ids(false).includes('github'))
  } finally {
    config.github.clientId = was
  }
  assert.deepEqual(catalog().filter((c) => c.beta).map((c) => c.id), ['shopify', 'stripe_link', '1password', 'plaid'])
})

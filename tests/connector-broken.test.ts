// A connected account that stops letting Impulse in (the person removed its access, changed their password, or
// Google expired the grant). The refresh is refused with invalid_grant; from then the account is marked broken
// once, the agent is told once so it sends a reconnect link, Settings shows Reconnect, and the hourly mail
// waits and the six-hourly reads leave it alone until it is connected again. Every provider is a stand-in.
import { api, calls, hasDb, jsonResponse, on, opts, person, reset, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, jobs, users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { accessToken, accountsOf, saveTokens } from '../src/connect/oauth.ts'
import { checkMailWaits, openMailWait } from '../src/connect/mailwait.ts'
import { queueObservations } from '../src/connect/observe.ts'
import { describeEvent } from '../src/agent/context.ts'
import { originOf } from '../src/agent/turn.ts'
import { uninstall } from './helpers/model.ts'
import { seal } from '../src/vault/kms.ts'

const KEYS = ['google', 'microsoft'] as const
const savedKeys = Object.fromEntries(KEYS.map((k) => [k, { ...config[k] }]))
const HOUR = 3600_000
const TOKEN = 'https://oauth2.googleapis.com/token'
const MS_TOKEN = 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
const REVOKED = { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }

before(async () => {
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

const tokenCalls = (url = TOKEN) => calls.filter((c) => c.url === url).length
const brokenAt = async (userId: string, provider = 'google') => (await q<{ account: string; broken_at: Date | null }>(`SELECT account, broken_at FROM connectors WHERE user_id = $1 AND provider = $2 ORDER BY created_at`, [userId, provider]))
const brokenEvents = async (userId: string) => (await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'connector_broken'`, [userId]))
/** An account whose access token has run out, so the next use asks for a new one. */
const expired = (userId: string, account = 'me@gmail.com', provider = 'google') => saveTokens(userId, provider, { access_token: 'old', refresh_token: 'r1', expires_at: Date.now() - 1 }, account)

test('a refresh Google refuses with invalid_grant says the code, marks that account broken once, and tells the agent once', opts, async () => {
  const a = await person()
  await expired(a.u.id)
  await saveTokens(a.u.id, 'google', { access_token: 'work', expires_at: Date.now() + HOUR }, 'me@work.com')
  on(TOKEN, () => jsonResponse(REVOKED, 400))
  await assert.rejects(accessToken(a.u.id, 'google', 'me@gmail.com'), (err: Error & { code?: string }) => {
    assert.equal(err.code, 'invalid_grant')
    assert.match(err.message, /invalid_grant/)
    assert.match(err.message, /connect again/, 'the agent reading it knows what to do')
    return true
  })
  const [main, work] = await brokenAt(a.u.id)
  assert.ok(main!.broken_at, 'the refused account is marked broken')
  assert.equal(work!.broken_at, null, 'another account of theirs is not')
  const [told, ...more] = await brokenEvents(a.u.id)
  assert.deepEqual(told!.payload, { provider: 'google', account: 'me@gmail.com' })
  assert.deepEqual(more, [])
  assert.equal((await jobs.pending(a.u.id, 'agent_turn')).length, 1, 'the agent is woken to send a reconnect link')
  // Used again, a broken account is not refreshed again and the agent is not told again.
  await assert.rejects(accessToken(a.u.id, 'google', 'me@gmail.com'), /connect again/)
  assert.equal(tokenCalls(), 1)
  assert.equal((await brokenEvents(a.u.id)).length, 1)
  assert.equal(await accessToken(a.u.id, 'google', 'me@work.com'), 'work')
})

test('what the agent is told names the account and asks for one reconnect link', () => {
  const told = describeEvent({ id: 'e', kind: 'connector_broken', payload: { provider: 'google', account: 'me@gmail.com' }, createdAt: new Date() }, 'UTC')
  assert.match(told, /me@gmail\.com/)
  assert.match(told, /connect_account/)
  assert.match(told, /google/)
  // Sent as news from a task is, never as a check-in that quiet hours or the daily cap could drop.
  assert.equal(originOf([{ id: 'e', kind: 'connector_broken', payload: {}, createdAt: new Date() }]).origin, 'task')
})

test('a refusal that is not invalid_grant (Google down) marks nothing broken', opts, async () => {
  const a = await person()
  await expired(a.u.id)
  on(TOKEN, () => jsonResponse({ error: 'internal_failure', error_description: 'Backend Error' }, 500))
  await assert.rejects(accessToken(a.u.id, 'google'), (err: Error & { code?: string }) => err.code === 'internal_failure' && /internal_failure/.test(err.message))
  assert.equal((await brokenAt(a.u.id))[0]!.broken_at, null)
  assert.deepEqual(await brokenEvents(a.u.id), [])
})

test('a refresh that finishes after the account was disconnected does not bring it back', opts, async () => {
  const a = await person()
  await expired(a.u.id)
  // The person taps Disconnect while Google is answering the refresh.
  on(TOKEN, async () => {
    await api('/api/connectors/google/disconnect', { cookie: a.cookie, body: {} })
    return jsonResponse({ access_token: 'renewed', expires_in: 3600 })
  })
  await accessToken(a.u.id, 'google').catch(() => undefined)
  assert.deepEqual(await q(`SELECT account FROM connectors WHERE user_id = $1`, [a.u.id]), [], 'the disconnected account stays disconnected')
})

test('a refresh that finishes after the account was marked broken does not mend it', opts, async () => {
  const a = await person()
  await expired(a.u.id)
  on(TOKEN, async () => {
    await q(`UPDATE connectors SET broken_at = now() WHERE user_id = $1`, [a.u.id])
    return jsonResponse({ access_token: 'renewed', expires_in: 3600 })
  })
  await accessToken(a.u.id, 'google').catch(() => undefined)
  assert.ok((await brokenAt(a.u.id))[0]!.broken_at)
})

test('Settings shows Reconnect for the broken account, and connecting it again clears it', opts, async () => {
  const a = await person()
  await expired(a.u.id)
  await saveTokens(a.u.id, 'google', { access_token: 'work', expires_at: Date.now() + HOUR }, 'me@work.com')
  on(TOKEN, () => jsonResponse(REVOKED, 400))
  await accessToken(a.u.id, 'google', 'me@gmail.com').catch(() => undefined)
  const list = (await api('/api/connectors', { cookie: a.cookie })).data.connectors as Array<{ id: string; connected: boolean; accounts: string[]; broken?: string[] }>
  const google = list.find((c) => c.id === 'google')!
  assert.equal(google.connected, true)
  assert.deepEqual(google.accounts, ['me@gmail.com', 'me@work.com'])
  assert.deepEqual(google.broken, ['me@gmail.com'])
  // Connecting the same account again mends it.
  await saveTokens(a.u.id, 'google', { access_token: 'new', refresh_token: 'r2', expires_at: Date.now() + HOUR }, 'me@gmail.com')
  assert.equal((await brokenAt(a.u.id))[0]!.broken_at, null)
  assert.equal(await accessToken(a.u.id, 'google', 'me@gmail.com'), 'new')
  assert.deepEqual(((await api('/api/connectors', { cookie: a.cookie })).data.connectors as Array<{ id: string; broken?: string[] }>).find((c) => c.id === 'google')!.broken, [])
})

test('a mail wait on a broken account pauses without asking Google again, and resumes once it is connected again', opts, async () => {
  const a = await person()
  await expired(a.u.id)
  const t0 = Date.now()
  await openMailWait(a.u.id, { about: 'a refund', thread: 't1', account: 'me@gmail.com' }, new Date(t0))
  on(TOKEN, () => jsonResponse(REVOKED, 400))
  let gmail = 0
  on('https://gmail.googleapis.com/', () => (gmail++, jsonResponse({ id: 't1', messages: [{ id: 'm9', labelIds: ['INBOX'], snippet: 'Refunded', internalDate: String(t0 + 2 * HOUR), payload: { headers: [{ name: 'From', value: 'shop@example.com' }, { name: 'Subject', value: 'Refund' }] } }] })))
  assert.equal(await checkMailWaits(a.u.id, new Date(t0 + HOUR + 1000)), 0)
  assert.equal(tokenCalls(), 1)
  const [wait] = await q<{ active: boolean }>(`SELECT active FROM schedules WHERE user_id = $1 AND kind = 'mail'`, [a.u.id])
  assert.equal(wait!.active, true, 'the wait is kept, not ended')
  // An hour on, nothing is asked: not the token, not Gmail.
  await checkMailWaits(a.u.id, new Date(t0 + 2 * HOUR + 2000))
  assert.equal(tokenCalls(), 1)
  assert.equal(gmail, 0)
  // Connected again: the next look reads Gmail and wakes the agent with what came.
  await saveTokens(a.u.id, 'google', { access_token: 'new', expires_at: Date.now() + HOUR }, 'me@gmail.com')
  await events.take(a.u.id)
  assert.equal(await checkMailWaits(a.u.id, new Date(t0 + 3 * HOUR + 3000)), 1)
  assert.equal(gmail, 1)
})

test('a mail wait whose account Google stops answering (401) before its token runs out is kept, and pauses once the refresh is refused', opts, async () => {
  const a = await person()
  await saveTokens(a.u.id, 'google', { access_token: 'revoked-now', refresh_token: 'r1', expires_at: Date.now() + 30 * 60_000 }, 'me@gmail.com')
  const t0 = Date.now()
  await openMailWait(a.u.id, { about: 'a refund', thread: 't1', account: 'me@gmail.com' }, new Date(t0))
  on('https://gmail.googleapis.com/', () => jsonResponse({ error: { code: 401, message: 'Request had invalid authentication credentials.' } }, 401))
  on(TOKEN, () => jsonResponse(REVOKED, 400))
  await checkMailWaits(a.u.id, new Date(t0 + HOUR + 1000))
  const [wait] = await q<{ active: boolean }>(`SELECT active FROM schedules WHERE user_id = $1 AND kind = 'mail'`, [a.u.id])
  assert.equal(wait!.active, true, 'kept, to resume once connected again')
  // The token runs out: the refresh is refused, and the account is marked broken and the agent told.
  await q(`UPDATE connectors SET sealed = $2 WHERE user_id = $1`, [a.u.id, Buffer.from(await seal({ access_token: 'revoked-now', refresh_token: 'r1', expires_at: Date.now() - 1 }, `connector:${a.u.id}:google`))])
  await checkMailWaits(a.u.id, new Date(t0 + 2 * HOUR + 2000))
  assert.ok((await brokenAt(a.u.id))[0]!.broken_at)
  assert.equal((await brokenEvents(a.u.id)).length, 1)
})

test('the six-hourly read leaves a broken Google account alone and reads it again once it is connected again', opts, async () => {
  const a = await person()
  await users.touch(a.u.id, 'user')
  await expired(a.u.id)
  on(TOKEN, () => jsonResponse(REVOKED, 400))
  await accessToken(a.u.id, 'google').catch(() => undefined)
  await q(`DELETE FROM jobs`)
  await queueObservations()
  assert.equal((await jobs.pending(a.u.id, 'observe')).length, 0, 'no read is queued for it')
  assert.deepEqual(await accountsOf(a.u.id, 'google', { working: true }), [])
  await saveTokens(a.u.id, 'google', { access_token: 'new', expires_at: Date.now() + HOUR }, 'me@gmail.com')
  await queueObservations()
  assert.equal((await jobs.pending(a.u.id, 'observe')).length, 1, 'read at the next pass once connected again')
})

test('Outlook, which shares the same refresh, is marked broken the same way', opts, async () => {
  const a = await person()
  await expired(a.u.id, 'me@outlook.com', 'outlook')
  on(MS_TOKEN, () => jsonResponse({ error: 'invalid_grant', error_description: 'AADSTS70000: The provided grant has expired due to it being revoked.' }, 400))
  await assert.rejects(accessToken(a.u.id, 'outlook'), /invalid_grant/)
  assert.ok((await brokenAt(a.u.id, 'outlook'))[0]!.broken_at)
  assert.deepEqual((await brokenEvents(a.u.id))[0]!.payload, { provider: 'outlook', account: 'me@outlook.com' })
  assert.equal(tokenCalls(MS_TOKEN), 1)
})

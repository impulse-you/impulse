// Several Google accounts (personal and work), as Instinct allows: each kept apart, actions on the main one
// unless another is named, searches across all of them.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { accessToken, accountsOf, saveTokens, servicesOf } from '../src/connect/oauth.ts'
import { googleTools } from '../src/connect/google.ts'
import { connectorList } from '../src/web/api.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const realFetch = globalThis.fetch
before(async () => {
  setKek(new LocalKek())
  if (hasDb) await wipe()
})
after(async () => {
  globalThis.fetch = realFetch
  setKek(undefined)
  if (hasDb) await closeDb()
})

test('a second Google account is added beside the first, not in its place, and each is used on its own', opts, async () => {
  const u = await users.create('+15550008100', { status: 'active', agentEmail: 'ga01@mail.impulse.you' })
  await saveTokens(u.id, 'google', { access_token: 'tok-personal' }, 'Me@Gmail.com')
  await saveTokens(u.id, 'google', { access_token: 'tok-work' }, 'me@work.example')
  await saveTokens(u.id, 'google', { access_token: 'tok-personal-2' }, 'me@gmail.com')
  assert.deepEqual(await accountsOf(u.id, 'google'), ['me@gmail.com', 'me@work.example'], 'the same account again refreshes it; the first stays main')
  assert.equal(await accessToken(u.id, 'google'), 'tok-personal-2', 'the main account by default')
  assert.equal(await accessToken(u.id, 'google', 'ME@work.example'), 'tok-work')
  await assert.rejects(accessToken(u.id, 'google', 'other@x.com'), /not one of their connected google accounts/)
  const list = (await connectorList(u.id)).connectors.find((c) => c.id === 'google')!
  assert.deepEqual([list.connected, list.accounts], [true, ['me@gmail.com', 'me@work.example']])

  // Settings shows, for each account, the parts of it the person allowed: Google reports what was ticked.
  const G = 'https://www.googleapis.com/auth/'
  await saveTokens(u.id, 'google', { access_token: 'tok-personal-3', scope: `openid ${G}userinfo.email ${G}gmail.modify ${G}calendar.events ${G}tasks ${G}drive ${G}documents ${G}spreadsheets ${G}presentations ${G}contacts.readonly` }, 'me@gmail.com')
  await saveTokens(u.id, 'google', { access_token: 'tok-work-2', scope: `openid ${G}userinfo.email ${G}calendar.readonly` }, 'me@work.example')
  const access = (await connectorList(u.id)).connectors.find((c) => c.id === 'google')!.access
  assert.deepEqual(access['me@gmail.com'], ['mail', 'calendar', 'tasks', 'drive', 'docs', 'sheets', 'slides', 'contacts'])
  assert.deepEqual(access['me@work.example'], ['calendar'], 'only what that account allowed')
  assert.deepEqual(servicesOf('google', ['openid', 'email']), [], 'signing in alone lets it use nothing')
  assert.deepEqual(servicesOf('github', ['repo']), [], 'other providers have one part only')
  // Putting the first account back as it was, for the checks below.
  await saveTokens(u.id, 'google', { access_token: 'tok-personal-2' }, 'me@gmail.com')
  await saveTokens(u.id, 'google', { access_token: 'tok-work' }, 'me@work.example')

  const seen: string[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const auth = String((init.headers as Record<string, string>).authorization)
    seen.push(auth)
    if (String(url).includes('/messages?')) return new Response(JSON.stringify({ messages: auth.includes('work') ? [{ id: 'w1' }] : [{ id: 'p1' }] }))
    return new Response(JSON.stringify({ id: String(url).includes('w1') ? 'w1' : 'p1', threadId: 't', snippet: auth.includes('work') ? 'standup notes' : 'flight booking', payload: { headers: [{ name: 'Subject', value: auth.includes('work') ? 'Standup' : 'Your flight' }] } }))
  }) as typeof fetch
  const tools = Object.fromEntries(googleTools(u.id).map((t) => [t.name, t]))
  const both = String(await tools.gmail_search!.run({ query: 'newer_than:7d' }))
  assert.match(both, /In me@gmail\.com:[\s\S]*Your flight/)
  assert.match(both, /In me@work\.example:[\s\S]*Standup/)
  seen.length = 0
  const one = String(await tools.gmail_search!.run({ query: 'x', account: 'me@work.example' }))
  assert.match(one, /Standup/)
  assert.doesNotMatch(one, /Your flight/)
  assert.ok(seen.every((a) => a.includes('tok-work')), 'a named account uses only its own token')

  // Disconnecting one account leaves the other.
  await q(`DELETE FROM connectors WHERE user_id = $1 AND provider = 'google' AND account = 'me@gmail.com'`, [u.id])
  assert.deepEqual(await accountsOf(u.id, 'google'), ['me@work.example'])
  assert.equal(await accessToken(u.id, 'google'), 'tok-work', 'the remaining one is now the main account')
})

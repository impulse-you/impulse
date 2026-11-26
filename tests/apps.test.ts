import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { githubTools, linearTools } from '../src/connect/apps.ts'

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

test('connected-app tools call the provider with the person\'s sealed token (R7.4)', opts, async () => {
  const u = await users.create('+15550008000', { status: 'active', agentEmail: 'apps01@mail.impulse.you' })
  await saveTokens(u.id, 'github', { access_token: 'gho_test' })
  await saveTokens(u.id, 'linear', { access_token: 'lin_test' })
  const seen: Array<{ url: string; auth: string; body: unknown }> = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), auth: String((init.headers as Record<string, string>).authorization), body: init.body ? JSON.parse(String(init.body)) : undefined })
    if (String(url).includes('graphql')) return new Response(JSON.stringify({ data: { searchIssues: { nodes: [{ identifier: 'ENG-1', title: 'Bug', state: { name: 'Todo' }, url: 'https://linear.app/x' }] } } }))
    return new Response(JSON.stringify({ number: 7, html_url: 'https://github.com/o/r/issues/7' }))
  }) as typeof fetch
  const gh = Object.fromEntries(githubTools(u.id).map((t) => [t.name, t]))
  assert.match(String(await gh.github_create_issue!.run({ repo: 'o/r', title: 'Hi' })), /#7/)
  assert.deepEqual([seen[0]!.url, seen[0]!.auth, (seen[0]!.body as { title: string }).title], ['https://api.github.com/repos/o/r/issues', 'Bearer gho_test', 'Hi'])
  const li = Object.fromEntries(linearTools(u.id).map((t) => [t.name, t]))
  assert.match(String(await li.linear_search!.run({ query: 'bug' })), /ENG-1 Bug \(Todo\)/)
  assert.equal(seen[1]!.auth, 'Bearer lin_test')
})

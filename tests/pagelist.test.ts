// The files Impulse has made for a person, as a list (issue #348): the Android app shows them in Settings, newest
// first, each with its title, its date and the link that opens it. Only the person's own, a page at a time.
import { api, fakeDist, hasDb, opts, person, reset, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { pages } from '../src/pages/pages.ts'
import { pageLink } from '../src/web/hosts.ts'

before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => assert.deepEqual(stray, [], 'nothing reached a real service'))
after(async () => {
  await stopServer()
  if (hasDb) await closeDb()
})

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
/** A file made `daysAgo` days ago. */
async function file(userId: string, title: string, daysAgo: number, o: { public?: boolean } = {}) {
  const made = await pages.create(userId, title, '<p>x</p>')
  await q(`UPDATE pages SET created_at = now() - make_interval(days => $2), updated_at = now() - make_interval(days => $2), is_public = $3 WHERE id = $1`, [made.id, daysAgo, !!o.public])
  return (await pages.byId(made.id))!
}

test('the list is for the signed-in person only, and holds only their own files', opts, async () => {
  assert.equal((await api('/api/pages')).status, 401)
  const a = await person()
  const b = await person()
  await file(b.u.id, 'Theirs', 1)
  assert.deepEqual((await api('/api/pages', { headers: bearer(a.token) })).data, { items: [], more: false })
  const mine = await file(a.u.id, 'A week of dinners', 2)
  const got = await api('/api/pages', { headers: bearer(a.token) })
  assert.equal(got.status, 200)
  assert.deepEqual(got.data.items.map((i: { title: string }) => i.title), ['A week of dinners'])
  const [one] = got.data.items
  assert.deepEqual(Object.keys(one).sort(), ['at', 'id', 'kind', 'link', 'public', 'title'])
  assert.deepEqual([one.id, one.kind, one.public, one.link], [mine.id, 'page', false, pageLink(mine)])
  assert.equal(new Date(one.at).getTime(), mine.updatedAt.getTime())
})

test('newest first, a page at a time, and the next page starts where the last one ended', opts, async () => {
  const { u, token } = await person()
  for (let i = 1; i <= 5; i++) await file(u.id, `File ${i}`, i)
  const first = await api('/api/pages?limit=2', { headers: bearer(token) })
  assert.deepEqual(first.data.items.map((i: { title: string }) => i.title), ['File 1', 'File 2'])
  assert.equal(first.data.more, true)
  const next = await api(`/api/pages?limit=2&before=${encodeURIComponent(first.data.items[1].at)}`, { headers: bearer(token) })
  assert.deepEqual(next.data.items.map((i: { title: string }) => i.title), ['File 3', 'File 4'])
  const last = await api(`/api/pages?limit=2&before=${encodeURIComponent(next.data.items[1].at)}`, { headers: bearer(token) })
  assert.deepEqual(last.data.items.map((i: { title: string }) => i.title), ['File 5'])
  assert.equal(last.data.more, false)
})

test('a page asks for a sensible number, and a date that is not one is a bad request', opts, async () => {
  const { u, token } = await person()
  for (let i = 1; i <= 3; i++) await file(u.id, `File ${i}`, i)
  // Nothing asked: the usual page. Too many asked: no more than the most a page holds.
  assert.equal((await api('/api/pages', { headers: bearer(token) })).data.items.length, 3)
  assert.equal((await api('/api/pages?limit=100000', { headers: bearer(token) })).data.items.length, 3)
  assert.equal((await api('/api/pages?limit=0', { headers: bearer(token) })).data.items.length, 3)
  assert.equal((await api('/api/pages?before=yesterday', { headers: bearer(token) })).status, 400)
})

test('a file open to anyone says so, so the app can tell a link to share from one that is theirs alone', opts, async () => {
  const { u, token } = await person()
  await file(u.id, 'Shared plan', 1, { public: true })
  await file(u.id, 'Private plan', 2)
  const got = await api('/api/pages', { headers: bearer(token) })
  assert.deepEqual(got.data.items.map((i: { title: string; public: boolean }) => [i.title, i.public]), [['Shared plan', true], ['Private plan', false]])
})

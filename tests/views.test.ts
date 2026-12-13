// View links (R13.12): a page Impulse made unasked is private, so the link that goes out in a chat app opens it for
// the person without a sign-in, read-only, for a week, and never signs a browser in. A chat app's link reader sees
// nothing of it, "only me" stops it at once, and after a week the tap asks for a sign-in.
import { api, fakeDist, hasDb, opts, person, reset, startServer, stopServer, stray, wa, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { identities, users } from '../src/db/repo.ts'
import { pages } from '../src/pages/pages.ts'
import { VIEW_DAYS, withViewLinks } from '../src/pages/views.ts'
import { sendToUser } from '../src/agent/outbox.ts'
import type { Doc } from '../shared/doc.ts'

before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  delete process.env.FILES_URL
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => assert.deepEqual(stray, [], 'nothing reached a real service'))
after(async () => {
  delete process.env.FILES_URL
  await stopServer()
  if (hasDb) await closeDb()
})

const doc: Doc = { lede: 'Notes for tomorrow.', sections: [{ heading: 'What is known', items: [{ text: 'The call is at 5:30.', source: { label: 'the invite', kind: 'calendar' } }] }] }
const tokenOf = (text: string) => /\/v\/([\w-]+)/.exec(text)?.[1]

test('links to their own pages made unasked become view links, and nothing else changes', opts, async () => {
  process.env.FILES_URL = 'https://files.example.test'
  const a = await person()
  const b = await person()
  const unasked = await pages.saveDoc(a.u.id, { title: 'Notes', doc, unasked: true }) as { id: string; url: string }
  const asked = await pages.saveDoc(a.u.id, { title: 'Asked', doc }) as { id: string; url: string }
  const others = await pages.saveDoc(b.u.id, { title: 'Theirs', doc, unasked: true }) as { id: string; url: string }
  const onApp = `${(await import('../src/agent/outbox.ts')).appLink(`/p/${unasked.id}`)}`
  const text = `I made you notes: ${unasked.url}\nAlso ${onApp}. Yours: ${asked.url}. Not yours: ${others.url}. Elsewhere: https://example.com/p/${unasked.id}`
  const out = await withViewLinks(a.u.id, text)
  const links = [...out.matchAll(/https?:\/\/[^\s]+?\/v\/[\w-]+/g)].map((m) => m[0])
  assert.equal(links.length, 2, 'both forms of the link to the page made unasked')
  assert.equal(links[0], links[1], 'one view link for one page in one message')
  assert.ok(out.includes(asked.url) && out.includes(others.url) && out.includes(`https://example.com/p/${unasked.id}`), 'every other link is left as it is')
  assert.equal(await withViewLinks(a.u.id, 'No links here.'), 'No links here.')
  const [{ n, days }] = await q<{ n: number; days: number }>(`SELECT count(*)::int AS n, round(extract(epoch FROM max(expires_at) - now()) / 86400)::int AS days FROM page_views WHERE user_id = $1`, [a.u.id])
  assert.deepEqual([n, days], [1, VIEW_DAYS])
})

test('a view link opens the page without a sign-in, many times, and shows a link reader nothing', opts, async () => {
  const a = await person()
  const made = await pages.saveDoc(a.u.id, { title: 'Notes for Prateek', doc, unasked: true }) as { id: string; url: string }
  const token = tokenOf(await withViewLinks(a.u.id, made.url))!
  const reader = await api(`/v/${token}`, { headers: { 'user-agent': 'WhatsApp/2.23.20.0 A' } })
  assert.equal(reader.status, 200)
  assert.doesNotMatch(JSON.stringify(reader.data), /Prateek/)
  assert.equal((await pages.byId(made.id))!.openedAt, null, 'a link reader is no open')
  for (let k = 0; k < 2; k++) {
    const r = await fetch(`${(await import('./helpers/acct-standins.ts')).base}/v/${token}`, { redirect: 'manual' })
    assert.equal(r.status, 200)
    const html = await r.text()
    assert.match(html, /Notes for Prateek/)
    assert.equal(r.headers.get('set-cookie'), null, 'no one is signed in')
    assert.doesNotMatch(html, /class="share"/, 'it is read-only')
  }
  assert.ok((await pages.byId(made.id))!.openedAt instanceof Date)
  // "Only me" stops it at once.
  await pages.update(a.u.id, made.id, { isPublic: false })
  assert.equal((await api(`/v/${token}`)).status, 404)
})

test('the Share screen says a sent link still opens a private doc, and turns those links off', opts, async () => {
  const a = await person()
  const made = await pages.saveDoc(a.u.id, { title: 'Notes', doc, unasked: true }) as { id: string; url: string }
  assert.equal((await api(`/api/pages/${made.id}`, { cookie: a.cookie })).data.viewsUntil, undefined, 'none sent yet')
  const token = tokenOf(await withViewLinks(a.u.id, made.url))!
  const seen = (await api(`/api/pages/${made.id}`, { cookie: a.cookie })).data
  assert.equal(seen.public, false)
  assert.ok(new Date(seen.viewsUntil).getTime() > Date.now() + (VIEW_DAYS - 1) * 86_400_000, 'it says until when')
  // It is already "only me", so choosing that again would post nothing: the links have their own control.
  const b = await person()
  assert.equal((await api(`/api/pages/${made.id}`, { cookie: b.cookie, body: { views: 'off' } })).status, 404, 'only its owner')
  assert.equal((await api(`/v/${token}`)).status, 200)
  assert.equal((await api(`/api/pages/${made.id}`, { cookie: a.cookie, body: { views: 'off' } })).status, 200)
  assert.equal((await api(`/v/${token}`)).status, 404)
  assert.equal((await api(`/api/pages/${made.id}`, { cookie: a.cookie })).data.viewsUntil, undefined)
})

test('an expired view link asks for a sign-in at the page’s own address', opts, async () => {
  const a = await person()
  const made = await pages.saveDoc(a.u.id, { title: 'Notes', doc, unasked: true }) as { id: string; url: string }
  const token = tokenOf(await withViewLinks(a.u.id, made.url))!
  await q(`UPDATE page_views SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [a.u.id])
  const r = await api(`/v/${token}`)
  assert.equal(r.status, 302)
  assert.equal(r.location, `/p/${made.id}`)
  assert.equal((await api('/v/not-a-token')).status, 404)
})

test('a message on WhatsApp carries a view link in place of the address that asks for a sign-in', opts, async () => {
  const a = await person()
  await identities.upsert(a.u.id, 'whatsapp', a.u.phone)
  await q(`UPDATE users SET last_user_msg_at = now() WHERE id = $1`, [a.u.id])
  const made = await pages.saveDoc(a.u.id, { title: 'Notes', doc, unasked: true }) as { id: string; url: string }
  await sendToUser((await users.byId(a.u.id))!, { kind: 'text', text: `I made you notes for tomorrow.\n${made.url}` }, { origin: 'reply', channel: 'whatsapp' })
  const sent = JSON.stringify(wa.sent)
  assert.equal(wa.sent.length, 1)
  assert.ok(tokenOf(sent), 'the WhatsApp message has a view link')
  assert.ok(!sent.includes(made.url), 'and not the address that asks for a sign-in')
  // The view link is a secret that opens the doc: it is never kept in the message the model and the export read.
  const [m] = await q<{ body: string }>(`SELECT body FROM messages WHERE user_id = $1 AND direction = 'out'`, [a.u.id])
  assert.equal(m!.body, `I made you notes for tomorrow.\n${made.url}`)
  assert.ok(!tokenOf(m!.body))
})

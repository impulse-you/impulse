// Docs Impulse writes (R13.11): lines in sections, each saying how it is known, drawn by the server. One made unasked
// (a check-in, the brief, a task Impulse began itself) is private, has no title in its link, is held to a title fit
// for a locked screen, and is limited per person per day. Storage is the in-memory stand-in.
import { api, fakeDist, hasDb, opts, person, r2, reset, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { readDoc, fromAccount, type Doc } from '../shared/doc.ts'
import { docRefused, renderDoc, sourceLine } from '../src/pages/doc.ts'
import { DOCS_UNASKED_A_DAY, pages, render } from '../src/pages/pages.ts'
import { docTools } from '../src/pages/doctools.ts'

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

const prep = (o: Partial<Doc> = {}): Doc => ({
  lede: 'Notes for your chat with Prateek, from the deck review.',
  sections: [
    { heading: 'What is known', items: [{ text: 'The Nexus call is on Wednesday at 5:30.', source: { label: "Anushka's calendar invite", kind: 'calendar', at: '2026-12-11', ref: 'ev-1' } }, { text: 'Spend most of the time on traction.' }] },
    { heading: 'Questions to bring', numbered: true, items: [{ text: 'What proof does a pre-seed fund expect from a solo founder?', source: { label: 'the deck review', kind: 'drive', at: '2026-12-10' } }] },
  ],
  ...o,
})

test('a doc is checked as the model gives it: what is missing or wrong is named, and the rest is trimmed', () => {
  assert.match(String(readDoc({ sections: [] })), /lede is missing/)
  assert.match(String(readDoc({ lede: 'x', sections: [] })), /sections is missing/)
  assert.match(String(readDoc({ lede: 'x', sections: [{ heading: 'h', items: [] }] })), /Section 1 has no items/)
  assert.match(String(readDoc({ lede: 'x', sections: [{ heading: 'h', items: [{ text: 't', source: { label: 'l', kind: 'rumour' } }] }] })), /source kind must be one of/)
  assert.match(String(readDoc({ lede: 'x', sections: [{ heading: 'h', items: [{ text: 't', source: { label: 'l', kind: 'mail', at: 'Dec 9' } }] }] })), /YYYY-MM-DD/)
  const d = readDoc({ lede: ' Notes. ', sections: [{ heading: ' H ', numbered: 'yes', items: [{ text: ' A line. ', source: null }] }] }) as Doc
  assert.deepEqual(d, { lede: 'Notes.', sections: [{ heading: 'H', items: [{ text: 'A line.' }] }] }, 'only a true numbered counts, and a null source is none')
  assert.equal(fromAccount(prep()), true)
  assert.equal(fromAccount({ lede: 'x', sections: [{ heading: 'h', items: [{ text: 't', source: { label: 'you', kind: 'said' } }] }] }), false)
})

test('every line is drawn with its source, and a line with none reads as a suggestion, never as a fact', () => {
  const html = renderDoc(prep(), 'Notes for <Prateek>')
  assert.match(html, /<h1>Notes for &lt;Prateek&gt;<\/h1>/, 'the title is escaped')
  assert.match(html, /<li><span>The Nexus call is on Wednesday at 5:30\.<\/span> <span class="src">\(Anushka's calendar invite, 11 Dec\)<\/span><\/li>/)
  assert.match(html, /<li class="guess"><span>Spend most of the time on traction\.<\/span> <span class="src">\(Impulse's suggestion\)<\/span><\/li>/)
  assert.match(html, /<ol><li>/, 'questions to bring are numbered')
  assert.equal(sourceLine({ label: 'the review', kind: 'inferred' }), "Impulse's suggestion, from the review")
})

test('a doc never keeps a number that identifies or pays, nor a health detail read from an account', () => {
  const line = (text: string, kind: 'mail' | 'said') => prep({ sections: [{ heading: 'H', items: [{ text, source: { label: 'x', kind } }] }] })
  assert.match(String(docRefused(line('Card 4111 1111 1111 1111 is on file.', 'said'), 'T', { unasked: false })), /a card number/)
  assert.match(String(docRefused(line('The results say diabetes.', 'mail'), 'T', { unasked: false })), /health detail/)
  assert.equal(docRefused(line('They have a peanut allergy.', 'said'), 'Dinner notes', { unasked: false }), undefined, 'what they said of their own health is theirs')
  assert.match(String(docRefused(prep(), 'Notes for the therapy visit', { unasked: true })), /locked screen.*"therapy"/)
  assert.equal(docRefused(prep(), 'Notes for the therapy visit', { unasked: false }), undefined, 'a doc they asked for is not held to the locked screen')
  assert.match(String(docRefused(prep({ lede: 'For your diabetes check.' }), 'Notes for Thursday', { unasked: true })), /health detail/, 'a doc made unasked keeps no health detail anywhere')
})

test('a doc made unasked is private, has no title in its link, and stops at the day’s limit', opts, async () => {
  process.env.FILES_URL = 'https://files.example.test'
  const a = await person()
  const made = await pages.saveDoc(a.u.id, { title: 'Notes for Prateek', doc: prep(), unasked: true, sourceRef: 'ev-1' })
  assert.ok('id' in made)
  assert.equal(made.url, `https://files.example.test/${made.id}`, 'no title in the link')
  const row = (await pages.byId(made.id))!
  assert.deepEqual([row.kind, row.isPublic, row.madeUnasked, row.fromAccount, row.sourceRef, row.r2Key], ['doc', false, true, true, 'ev-1', `pages/${made.id}.json`])
  assert.deepEqual(JSON.parse(new TextDecoder().decode(r2.get(row.r2Key)!.data)), prep())
  assert.equal((await pages.docFor(a.u.id, 'ev-1'))?.id, made.id)
  assert.match(render(row, JSON.stringify(prep())), /class="src">\(the deck review, 10 Dec\)/)
  for (let k = 1; k < DOCS_UNASKED_A_DAY; k++) assert.ok('id' in (await pages.saveDoc(a.u.id, { title: `Notes ${k}`, doc: prep(), unasked: true })))
  assert.match(String((await pages.saveDoc(a.u.id, { title: 'One more', doc: prep(), unasked: true }) as { refused: string }).refused), /already made 4 docs/)
  assert.ok('id' in (await pages.saveDoc(a.u.id, { title: 'Asked for', doc: prep() })), 'a doc they asked for is not counted')
  // Changing it keeps its link and counts a version; someone else cannot.
  const b = await person()
  assert.match(String((await pages.saveDoc(b.u.id, { id: made.id, title: 'Mine', doc: prep() }) as { refused: string }).refused), /no doc/)
  const edited = await pages.saveDoc(a.u.id, { id: made.id, title: 'Notes for Prateek, moved', doc: prep({ lede: 'Moved to Thursday.' }) })
  assert.deepEqual(edited, { id: made.id, url: made.url })
  assert.deepEqual([(await pages.byId(made.id))!.version, (await pages.byId(made.id))!.title], [2, 'Notes for Prateek, moved'])
  await assert.rejects(pages.update(a.u.id, made.id, { html: '<p>x</p>' }), /is a doc/)
})

test('make_doc never makes a second doc for one event, and opening a doc as its owner marks it read', opts, async () => {
  const a = await person()
  const made: string[] = []
  const [make] = docTools(a.u.id, { unasked: () => true, made: (d) => made.push(d.id) })
  const first = await make!.run({ title: 'Notes for Prateek', doc: prep(), event_id: 'ev-9' })
  assert.match(String(first), /^Doc \w+/)
  assert.match(String(await make!.run({ title: 'Again', doc: prep(), event_id: 'ev-9' })), /already have a doc for this event/)
  assert.equal(made.length, 1)
  assert.match(String(await make!.run({ title: 'Your divorce papers', doc: prep() })), /locked screen/)
  const id = made[0]!
  assert.equal((await pages.byId(id))!.openedAt, null)
  const b = await person()
  assert.equal((await api(`/p/${id}`, { cookie: b.cookie })).status, 404, 'someone else is told it is private')
  assert.equal((await pages.byId(id))!.openedAt, null, 'and that is no open')
  const r = await api(`/p/${id}`, { cookie: a.cookie })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'none'/, 'a doc runs no script')
  assert.ok((await pages.byId(id))!.openedAt instanceof Date)
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM pages WHERE user_id = $1 AND made_unasked`, [a.u.id])
  assert.equal(n, 1)
})

test('a doc made unasked and never opened is removed after 60 days, with its file; one that was opened stays', opts, async () => {
  const { retentionPass } = await import('../src/db/retention.ts')
  const a = await person()
  const old = await pages.saveDoc(a.u.id, { title: 'Old notes', doc: prep(), unasked: true }) as { id: string }
  const read = await pages.saveDoc(a.u.id, { title: 'Read notes', doc: prep(), unasked: true }) as { id: string }
  const asked = await pages.saveDoc(a.u.id, { title: 'Asked notes', doc: prep() }) as { id: string }
  await pages.opened(read.id)
  await q(`UPDATE pages SET updated_at = now() - interval '61 days' WHERE user_id = $1`, [a.u.id])
  const gone: string[] = []
  const out = await retentionPass({ removeFile: async (k) => void gone.push(k) })
  assert.equal(out.unopenedDocs, 1)
  assert.deepEqual(gone, [`pages/${old.id}.json`])
  assert.equal(await pages.byId(old.id), undefined)
  assert.ok(await pages.byId(read.id), 'opened, so kept')
  assert.ok(await pages.byId(asked.id), 'asked for, so kept')
})

test('Delete imported data removes the docs read from their accounts, with their files, and keeps the rest', opts, async () => {
  const { deleteImportedData } = await import('../src/web/account.ts')
  const a = await person()
  const imported = await pages.saveDoc(a.u.id, { title: 'From mail', doc: prep() }) as { id: string }
  const theirs = await pages.saveDoc(a.u.id, { title: 'From chat', doc: { lede: 'What you told me.', sections: [{ heading: 'H', items: [{ text: 'You like window seats.', source: { label: 'you', kind: 'said' } }] }] } }) as { id: string }
  await deleteImportedData(a.u.id)
  assert.equal(await pages.byId(imported.id), undefined)
  assert.equal(r2.has(`pages/${imported.id}.json`), false, 'its file went first')
  assert.ok(await pages.byId(theirs.id))
  assert.ok(r2.has(`pages/${theirs.id}.json`))
})

// Generated pages (R13): the look put on when a page is opened, the card its link gets in a chat app,
// the picture at the top, and the PDF.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { handle } from '../src/server.ts'
import '../src/routes.ts'
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { config } from '../src/config.ts'
import { bodyOf, lightJpeg, pages, render, type PageRow } from '../src/pages/pages.ts'
import { pagePdf, pdfName } from '../src/pages/pdf.ts'
import { setMachines } from '../src/computer/machines.ts'
import { getObject, putObject } from '../src/storage/r2.ts'

const r2 = { skip: hasDb && config.r2.accessKeyId ? false : 'needs the test database and R2' }
let server: Server
let base = ''
before(async () => {
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  setMachines(undefined)
  await new Promise<void>((r) => server.close(() => r()))
  await closeDb()
})

const row = (o: Partial<PageRow> = {}): PageRow => ({ id: 'abc', userId: 'u', title: 'A week of meals', isPublic: true, r2Key: 'pages/abc.html', summary: null, imageKey: null, madeFor: null, kind: 'page', dataLocked: false, publicUntil: null, version: 1, createdAt: new Date('2026-12-01T20:05:00Z'), updatedAt: new Date('2026-12-01T20:05:00Z'), madeUnasked: false, openedAt: null, fromAccount: false, sourceRef: null, ...o })
const tag = (html: string, name: string) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1]
/** A page as it was stored before the look moved to opening time. */
const OLD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Trip</title><meta name="robots" content="noindex">
<style>
:root{--ink:#16171a}
</style></head><body><main><h1>Trip</h1><table><tr><th>Day</th></tr></table><footer>Made by Impulse</footer></main></body></html>`

test('a page made before the new look is opened in it: only what the agent wrote is kept', () => {
  assert.deepEqual(bodyOf(OLD), { body: '<h1>Trip</h1><table><tr><th>Day</th></tr></table>', whole: false })
  const html = render(row({ title: 'Trip' }), OLD)
  assert.equal(html.match(/<h1/g)!.length, 1, 'its own heading, not a second one')
  assert.equal(html.match(/<style>/g)!.length, 1, 'one stylesheet: the current one')
  assert.match(html, /@font-face\{font-family:Geist/)
  assert.match(html, /<div class="scroll"><table>/, 'a wide table scrolls inside itself instead of pushing the page sideways')
})

test('the page says its title, who it is for and the day it was made where its owner lives', () => {
  const html = render(row({ madeFor: 'Asha' }), '<p class="lede">Seven days.</p>', { timeZone: 'Asia/Kolkata' })
  assert.match(html, /<h1>A week of meals<\/h1><p class="lede">/, 'the title is added when the agent left it out')
  // 20:05 UTC on 1 Dec is already 2 Dec in India.
  assert.match(html, /<span>Made for Asha · 2 Dec<\/span>/)
  assert.match(html, /on Wed 2 Dec 2026\.<\/footer><script>/)
  assert.match(render(row(), '<p>x</p>'), /<span>1 Dec<\/span>/, 'no name, no "Made for"')
  assert.match(render(row({ version: 3, updatedAt: new Date('2026-12-04T10:00:00Z') }), '<p>x</p>'), /on Tue 1 Dec 2026, updated Fri 4 Dec 2026\./)
  assert.match(render(row({ title: 'A <b> & "c"' }), '<p>x</p>'), /<title>A &lt;b&gt; &amp; &quot;c&quot;<\/title>/)
})

test('a link to a page gets a card in a chat app: title, one line, picture', () => {
  const html = render(row({ summary: 'A balanced week of home food.' }), '<p>Seven days of meals.</p>')
  assert.equal(tag(html, 'og:title'), 'A week of meals')
  assert.equal(tag(html, 'og:description'), 'A balanced week of home food.')
  assert.equal(tag(html, 'og:site_name'), 'Impulse')
  assert.match(tag(html, 'og:url')!, /\/p\/abc$/)
  assert.match(tag(html, 'og:image')!, /\/brand\/page-card\.png\?v=2$/, 'a page without a picture shows Impulse’s own')
  // No summary: the page's first words, without the heading or any markup, cut at a word.
  const long = render(row(), `<h1>Heading</h1><style>p{}</style><p>${'word '.repeat(60)}</p>`)
  assert.ok(tag(long, 'og:description')!.startsWith('word word') && tag(long, 'og:description')!.endsWith('…') && tag(long, 'og:description')!.length <= 160)
  // A page with a picture: the picture on the card and on the page, before the first section.
  const pic = render(row({ imageKey: 'pages/abc-made-1.jpg' }), '<p class="lede">Intro.</p><h2>The week</h2>')
  assert.match(tag(pic, 'og:image')!, /\/m\/pages\/abc-made-1\.jpg\?s=/)
  assert.match(pic, /<p class="lede">Intro\.<\/p><figure><img src="[^"]+abc-made-1\.jpg[^"]*" alt=""><figcaption>Illustrative picture, made by Impulse\.<\/figcaption><\/figure><h2>/)
  assert.doesNotMatch(render(row({ imageKey: 'pages/abc-photo-1.jpg' }), '<p>x</p>'), /<figcaption>/, 'their own photo is not called illustrative')
  assert.match(render(row({ imageKey: 'pages/abc-photo-1.jpg' }), '<h1>T</h1><p>one</p><table></table>'), /<p>one<\/p><figure>/, 'no sections: after the opening lines')
})

test('a page opens with a short animation on a screen, and never in print or for someone who asked for less motion', () => {
  const html = render(row(), '<p class="lede">Seven days.</p>')
  // Every animated rule sits inside this one block, so nothing is hidden where animations do not run.
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!
  const inside = /@media screen and \(prefers-reduced-motion:no-preference\)\{([\s\S]*?)\}\}/.exec(css)![1]!
  assert.match(inside, /main>\*\{animation:rise/)
  assert.doesNotMatch(css.replace(inside, ''), /animation:/, 'no animation outside it')
  assert.match(css, /@media print\{[\s\S]*\.top\{position:static/, 'the header that stays in view on a screen is an ordinary line on paper')
  assert.match(html, /<header class="top"><div><a href="https:\/\/impulse\.you">/)
})

test('only the owner is shown the way to share a page', () => {
  assert.match(render(row(), '<p>x</p>', { owner: true }), /<a class="share" href="\/p\/abc\/share">Share<\/a>/)
  assert.doesNotMatch(render(row(), '<p>x</p>'), /class="share"/)
})

test('a page with no paragraph gets no line on its card, not a run of table cells', () => {
  assert.equal(tag(render(row(), '<h1>Plan</h1><table><tr><th>Day</th><th>Meal</th></tr><tr><td>Mon</td><td>Poha</td></tr></table>'), 'og:description'), undefined)
  assert.equal(tag(render(row(), '<h1>Plan</h1><table><tr><td>Mon</td></tr></table><p><b>Every day:</b> warm water on waking.</p>'), 'og:description'), 'Every day: warm water on waking.')
})

test('a whole document the agent wrote keeps its own look and still gets a card', () => {
  const html = render(row(), '<!doctype html><html><head><title>x</title></head><body><canvas></canvas></body></html>')
  assert.equal(tag(html, 'og:title'), 'A week of meals')
  assert.doesNotMatch(html, /font-family:Geist/)
})

test('a page’s picture is made light enough for a link card', () => {
  const big = new PNG({ width: 2400, height: 1600 })
  big.data.fill(200)
  const out = jpeg.decode(lightJpeg(PNG.sync.write(big)), { useTArray: true })
  assert.deepEqual([out.width, out.height], [1200, 800])
  const small = jpeg.encode({ data: Buffer.alloc(40 * 40 * 4, 120), width: 40, height: 40 }, 80).data
  assert.equal(lightJpeg(small), small, 'a small JPEG is used as it is')
  assert.throws(() => lightJpeg(new TextEncoder().encode('GIF89a')), /PNG or a JPEG/)
})

test('a PDF is named after the page, in plain letters', () => {
  assert.equal(pdfName('Weekly meal plan: 7 days / veg'), 'Weekly meal plan 7 days veg.pdf')
  assert.equal(pdfName('साप्ताहिक योजना'), 'Page.pdf')
})

test('a page is opened with its picture and card; only the owner’s own files can be its picture; the PDF is a named file of theirs', r2, async () => {
  const u = await users.create('+15550001301', { agentEmail: 'pgtest@mail.impulse.you' })
  const other = await users.create('+15550001302', { agentEmail: 'pgtest2@mail.impulse.you' })
  const png = new PNG({ width: 300, height: 200 })
  png.data.fill(180)
  await putObject(`images/${u.id}/pic.png`, PNG.sync.write(png), 'image/png')
  await assert.rejects(pages.create(other.id, 'Theirs', '<p>x</p>', { image: `images/${u.id}/pic.png` }), /not one of their pictures/)
  const p = await pages.create(u.id, 'A week of meals', '<p class="lede">Seven days.</p><h2>The week</h2>', { isPublic: true, summary: 'Home food for a week.', image: `r2:images/${u.id}/pic.png`, madeFor: 'Asha' })
  const made = (await pages.byId(p.id))!
  assert.match(made.imageKey!, new RegExp(`^pages/${p.id}-made-[0-9a-f]{8}\\.jpg$`))
  assert.equal((await getObject(made.imageKey!))!.contentType, 'image/jpeg')
  assert.deepEqual((await pages.keys(u.id)).sort(), [made.imageKey!, made.r2Key].sort(), 'both are erased with the account')

  // Opened by anyone (it is public), the way a chat app's link reader would.
  const r = await fetch(`${base}/p/${p.id}`, { headers: { 'user-agent': 'WhatsApp/2.23.20.0' } })
  const html = await r.text()
  assert.equal(r.status, 200)
  assert.equal(tag(html, 'og:description'), 'Home food for a week.')
  assert.match(html, /Made for Asha/)
  const picture = await fetch(tag(html, 'og:image')!.replace(/^https?:\/\/[^/]+/, base))
  assert.equal(picture.status, 200, 'the card’s picture opens without signing in')
  assert.equal(picture.headers.get('content-type'), 'image/jpeg')

  // A new picture replaces the old one, which is removed.
  await pages.update(u.id, p.id, { image: `images/${u.id}/pic.png`, summary: 'Changed.' })
  const edited = (await pages.byId(p.id))!
  assert.notEqual(edited.imageKey, made.imageKey)
  assert.equal(edited.summary, 'Changed.')
  assert.equal(edited.version, 2)
  assert.equal(await getObject(made.imageKey!), undefined)

  // The PDF: printed on the person's computer from the page's HTML, stored as their file with a name.
  const ran: string[] = []
  const wrote = new Map<string, string>()
  setMachines({
    ensure: async () => ({
      files: { write: async (path: string, data: string) => void wrote.set(path, data), read: async () => new TextEncoder().encode('%PDF-1.7 made') },
    }),
    run: async (_: unknown, cmd: string) => (ran.push(cmd), { stdout: '', stderr: '', exitCode: 0 }),
  } as never)
  const f = await pagePdf(u, edited)
  assert.equal(f.name, 'A week of meals.pdf')
  assert.equal(f.id, `files/${u.id}/pages/${p.id}-v2.pdf`)
  const stored = (await getObject(f.id))!
  assert.equal(stored.contentType, 'application/pdf')
  assert.equal(stored.meta.name, 'A week of meals.pdf')
  const printed = [...wrote.values()][0]!
  assert.match(printed, /<img src="data:image\/jpeg;base64,/, 'the picture is inside the file that is printed')
  assert.match(printed, /url\(data:font\/woff2;base64,/, 'and so are the fonts, so the lettering never depends on a download')
  assert.doesNotMatch(printed, /\/fonts\/geist\.woff2/)
  assert.ok(ran.some((c) => /google-chrome-stable --headless=new .*--print-to-pdf=/.test(c)))
  // When nothing comes out, it says so instead of storing an empty file.
  setMachines({ ensure: async () => ({ files: { write: async () => undefined, read: async () => { throw new Error('no such file') } } }), run: async () => ({ stdout: '', stderr: '', exitCode: 1 }) } as never)
  await assert.rejects(pagePdf(u, edited), /could not be made/)
})

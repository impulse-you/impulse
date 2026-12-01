// Generated pages (R13): itineraries, comparisons, guides, plans, dashboards.
// What the agent wrote lives in R2; the row says who owns it, whether it is
// public, and what its link's card shows. A page is edited in place: same
// link, new version. The look is put on when the page is opened, so every
// page, old or new, gets the current design.
import { randomBytes } from 'node:crypto'
import { and, desc, eq, sql } from 'drizzle-orm'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { config } from '../config.ts'
import { orm } from '../db/pool.ts'
import { pages as table } from '../db/schema.ts'
import { deleteObject, getObject, putObject } from '../storage/r2.ts'
import { mediaUrl } from '../storage/media.ts'
import { appLink } from '../agent/outbox.ts'
import { pageLink } from '../web/hosts.ts'

export type PageRow = typeof table.$inferSelect

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)

/** How to write a page, said once to every agent that makes one. */
export const PAGE_GUIDE = 'html is the body only, written to be read on a phone: no <h1> and no styling of the page as a whole (the title, the look, who it is for and the date are added). A <script>, with the few styles it needs, only when the page has to do something: a calculator, a splitter, a checklist that ticks. Open with <p class="lede">: one or two sentences on what this is and what you assumed. Then <h2> sections. For anything day by day or step by step, one block per day or step: <section><p class="eyebrow">Day 1</p><h3>Monday</h3><dl><dt>Breakfast</dt><dd>…</dd></dl></section>. Lists for tips and habits. <div class="note"><b>Before you start</b> …</div> for what the page is not and what you did not know. A <table> only to compare things side by side or when they ask for one, with at most 4 short columns. summary is one sentence about the page, shown on the card the link gets in chat.'

// ---- What was stored ------------------------------------------------------------

/** Pages made before the look moved to opening time were stored already wrapped; this is that wrapper. */
const OLD_SHELL = /^<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n<title>[^<]*<\/title><meta name="robots" content="noindex">\n<style>[\s\S]*?<\/style><\/head><body><main>([\s\S]*)<footer>Made by Impulse<\/footer><\/main><\/body><\/html>$/

/** The agent's own HTML out of what is stored: the body, or a whole document when it wrote one. */
export function bodyOf(stored: string): { body: string; whole: boolean } {
  const old = OLD_SHELL.exec(stored)
  if (old) return { body: old[1]!, whole: false }
  return { body: stored, whole: /<html[\s>]/i.test(stored) }
}

// ---- The look -------------------------------------------------------------------

const CSS = (fonts: string) => `
@font-face{font-family:Geist;src:url(${fonts}/geist.woff2) format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:Newsreader;src:url(${fonts}/newsreader.woff2) format("woff2");font-weight:200 800;font-display:swap}
:root{--ink:#16171a;--soft:#55575d;--faint:#8b8d93;--paper:#fbfbfa;--mist:#f2f2f0;--line:#e6e6e4;--sans:Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;--serif:Newsreader,ui-serif,Georgia,serif}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 var(--sans);overflow-wrap:break-word}
.top>div,main,body>footer{max-width:720px;margin:0 auto;padding-left:22px;padding-right:22px}
.top{position:sticky;top:0;z-index:5;background:rgba(251,251,250,.9);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border-bottom:1px solid var(--line);color:var(--soft);font-size:13px}
.top>div{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:14px;padding-bottom:13px}
.top img{height:20px;display:block;border-radius:0}
.top span{display:flex;align-items:center;gap:12px}.top .share{color:var(--ink);font-weight:500;text-decoration:none;border:1px solid var(--line);border-radius:999px;padding:5px 14px;background:#fff}
main{padding-top:30px;padding-bottom:56px}
h1{font:500 32px/1.15 var(--serif);letter-spacing:-.01em;margin:0 0 12px}
h2{font:500 23px/1.25 var(--serif);margin:40px 0 14px}
h3{font:500 20px/1.3 var(--serif);margin:28px 0 10px}section h3,.card h3{margin-top:0}
p{margin:0 0 14px}a{color:var(--ink);text-underline-offset:3px}
.lede{color:var(--soft);font-size:17px;margin-bottom:22px}
.eyebrow{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--faint);margin:0 0 2px}
.muted{color:var(--soft)}
section,.card{margin:0 0 14px;padding:18px;border:1px solid var(--line);border-radius:16px;background:#fff}
section>:last-child,.card>:last-child,.note>:last-child{margin-bottom:0}
dl{margin:0}dt{font-weight:600;font-size:14px;margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}
dt:first-of-type{margin-top:0;padding-top:0;border-top:0}dd{margin:2px 0 0;color:var(--soft)}
ul,ol{margin:0 0 14px;padding-left:22px}li{margin:6px 0}
.note{background:var(--mist);border-radius:14px;padding:16px 18px;margin:24px 0;font-size:15px;color:var(--soft)}
.note>b:first-child,.note>strong:first-child{display:block;color:var(--ink);margin-bottom:4px}
.scroll{overflow-x:auto;margin:14px -22px;padding:0 22px}
table{border-collapse:collapse;width:100%;font-size:15px;line-height:1.45}
@media(min-width:601px){table:has(tr>:nth-child(5)){min-width:640px}}
@media(max-width:600px){table.stack,table.stack tbody{display:block}table.stack thead,table.stack tr.head{display:none}table.stack tr{display:block;padding:16px 0;border-bottom:1px solid var(--line)}
table.stack td{display:block;border:0;padding:0 0 10px;color:var(--soft)}table.stack td:last-child{padding-bottom:0}
table.stack td:first-child{font:500 20px/1.3 var(--serif);color:var(--ink)}
table.stack td[data-label]:not(:first-child)::before{content:attr(data-label);display:block;font-weight:600;font-size:14px;color:var(--ink)}}
th,td{border-bottom:1px solid var(--line);padding:11px 14px 11px 0;text-align:left;vertical-align:top}
th:last-child,td:last-child{padding-right:0}
th{font-weight:600;font-size:13px;color:var(--soft)}td:first-child{font-weight:600}
img{max-width:100%;border-radius:12px}
figure{margin:24px 0}figure img{width:100%;display:block;border-radius:16px}figcaption{font-size:12px;color:var(--faint);margin-top:8px}
hr{border:0;border-top:1px solid var(--line);margin:28px 0}
body>footer{padding-top:18px;padding-bottom:40px;border-top:1px solid var(--line);color:var(--faint);font-size:13px}
body>footer a{color:inherit}
@media(min-width:720px){h1{font-size:40px}main{padding-top:44px}}
@keyframes rise{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
@keyframes show{from{opacity:0}to{opacity:1}}
@keyframes draw{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@media screen and (prefers-reduced-motion:no-preference){
.top>div>*{animation:show .5s ease both}
.top::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:1px;background:var(--ink);transform-origin:left;animation:draw .9s cubic-bezier(.2,.7,.2,1) both,show .6s ease 1.1s reverse both}
main>*{animation:rise .6s cubic-bezier(.2,.7,.2,1) both;animation-delay:.34s}
main>:nth-child(1){animation-delay:.1s}main>:nth-child(2){animation-delay:.18s}main>:nth-child(3){animation-delay:.26s}
figure img{animation:show .9s ease .3s both}}
@media print{@page{margin:16mm}body{background:#fff;font-size:11pt}.top>div,main,body>footer{max-width:none;padding-left:0;padding-right:0}
.top{position:static;background:none;-webkit-backdrop-filter:none;backdrop-filter:none}.top>div{padding-top:0}.top .share{display:none}main{padding-top:20px;padding-bottom:20px}section,.card,.note,figure,tr,li{break-inside:avoid}h1,h2,h3,.eyebrow{break-after:avoid}
.scroll{overflow:visible;margin:14px 0;padding:0}table{min-width:0!important}section,.card{background:none}}
`

/**
 * A table of five or more columns cannot be read across a phone: half of it sits off the side of the screen.
 * On a narrow screen each of its rows is shown as a block instead, every value under its column's name. This
 * names the cells; the stylesheet does the rest, and without it the table simply scrolls sideways.
 */
const STACK = `document.querySelectorAll('table').forEach(function(t){var r=t.rows[0];if(!r)return;var h=[].map.call(r.cells,function(c){return c.tagName==='TH'?c.textContent.trim():null});if(h.length<5||h.indexOf(null)>=0)return;t.classList.add('stack');r.classList.add('head');[].forEach.call(t.rows,function(x){[].forEach.call(x.cells,function(c,i){if(c.tagName==='TD'&&h[i])c.setAttribute('data-label',h[i])})})})`

/** The day a page was made, in its owner's time zone: "Tue 1 Dec 2026". */
function day(d: Date, timeZone = 'UTC', long = true): string {
  const f = (tz: string) => new Intl.DateTimeFormat('en-GB', { ...(long ? { weekday: 'short', year: 'numeric' } : {}), day: 'numeric', month: 'short', timeZone: tz }).format(d).replace(/,/g, '')
  try {
    return f(timeZone)
  } catch {
    return f('UTC')
  }
}

/** The page's first paragraph, for a card that was given no summary. A page with no paragraph gets no line: a run of table cells says nothing. */
function firstWords(body: string): string {
  const p = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(body.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' '))?.[1] ?? ''
  const text = p.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim()
  return text.length > 160 ? `${text.slice(0, 157).replace(/\s+\S*$/, '')}…` : text
}

/** What a chat app reads to draw the link's card: title, one line, picture. */
function cardTags(page: PageRow, body: string): string {
  const about = (page.summary ?? '').trim() || firstWords(body)
  const picture = page.imageKey ? mediaUrl(page.imageKey) : appLink('/brand/page-card.png')
  const size = page.imageKey ? '' : '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">'
  return `<meta property="og:type" content="article"><meta property="og:site_name" content="Impulse"><meta property="og:title" content="${esc(page.title)}">`
    + (about ? `<meta name="description" content="${esc(about)}"><meta property="og:description" content="${esc(about)}">` : '')
    + `<meta property="og:url" content="${pageLink(page)}"><meta property="og:image" content="${picture}">${size}<meta name="twitter:card" content="summary_large_image">`
}

/** Where the picture goes: before the first section, or after the opening lines when there are no sections. */
function withPicture(body: string, figure: string): string {
  const h2 = body.search(/<h2\b/i)
  if (h2 >= 0) return body.slice(0, h2) + figure + body.slice(h2)
  const opening = /^\s*(?:<h1\b[\s\S]*?<\/h1>\s*)?(?:<p\b[\s\S]*?<\/p>\s*){0,2}/i.exec(body)?.[0] ?? ''
  return opening + figure + body.slice(opening.length)
}

/**
 * The page as it is opened: the agent's HTML in Impulse's look, with the title, who it is for, the day it was
 * made, the picture, and the tags a chat app reads for the link's card. `picture` replaces the picture's link
 * (a PDF is made from a file, with the picture inside it).
 */
export function render(page: PageRow, stored: string, o: { timeZone?: string; picture?: string; owner?: boolean; signIn?: string } = {}): string {
  const { body: raw, whole } = bodyOf(stored)
  // A whole document the agent wrote keeps its own look; it still gets a card.
  if (whole) return /<\/head>/i.test(raw) ? raw.replace(/<\/head>/i, `${cardTags(page, '')}</head>`) : raw
  let body = raw.replace(/<table\b/gi, '<div class="scroll"><table').replace(/<\/table>/gi, '</table></div>')
  if (!/<h1\b/i.test(body)) body = `<h1>${esc(page.title)}</h1>${body}`
  if (page.imageKey) {
    const made = page.imageKey.includes('-made-')
    body = withPicture(body, `<figure><img src="${o.picture ?? mediaUrl(page.imageKey)}" alt="">${made ? '<figcaption>Illustrative picture, made by Impulse.</figcaption>' : ''}</figure>`)
  }
  const made = day(page.createdAt, o.timeZone)
  const changed = page.version > 1 && day(page.updatedAt, o.timeZone) !== made ? `, updated ${day(page.updatedAt, o.timeZone)}` : ''
  const who = [page.madeFor ? `Made for ${esc(page.madeFor)}` : '', day(page.createdAt, o.timeZone, false)].filter(Boolean).join(' · ')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(page.title)}</title><meta name="robots" content="noindex"><link rel="icon" href="${appLink('/brand/impulse-icon-light.svg')}" type="image/svg+xml">${cardTags(page, raw)}
<style>${CSS(appLink('/fonts'))}</style></head><body>
<header class="top"><div><a href="${config.siteUrl}"><img src="${appLink('/brand/impulse-logotype-ink.svg')}" alt="Impulse"></a><span>${who}${o.owner ? `<a class="share" href="/p/${page.id}/share">Share</a>` : o.signIn ? `<a class="share" href="${esc(o.signIn)}">Sign in</a>` : ''}</span></div></header>
<main>${body}</main>
<footer>Made by <a href="${config.siteUrl}">Impulse</a> on ${made}${changed}.</footer><script>${STACK}</script></body></html>`
}

// ---- The picture ----------------------------------------------------------------

const PICTURE_WIDTH = 1200
/** Chat apps skip a card picture that is too heavy; a JPEG this size stays well under what they take. */
const KEEP_AS_IS = 500 * 1024
/** Whose files may become a page's picture: ones made for this person or sent by them. */
const PICTURE_FROM = ['images', 'inbound', 'shots', 'files']

/** Shrinks RGBA pixels to `PICTURE_WIDTH` across (each new pixel is the average of the ones it covers), on white. */
function shrink(src: { data: Uint8Array; width: number; height: number }): { data: Buffer; width: number; height: number } {
  const width = Math.min(src.width, PICTURE_WIDTH)
  const height = Math.max(1, Math.round((src.height * width) / src.width))
  const out = Buffer.alloc(width * height * 4, 255)
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * src.height) / height)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * src.height) / height))
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * src.width) / width)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * src.width) / width))
      let r = 0, g = 0, b = 0, n = 0
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * src.width + sx) * 4
          const a = src.data[i + 3]! / 255
          r += src.data[i]! * a + 255 * (1 - a)
          g += src.data[i + 1]! * a + 255 * (1 - a)
          b += src.data[i + 2]! * a + 255 * (1 - a)
          n++
        }
      }
      const i = (y * width + x) * 4
      out[i] = r / n
      out[i + 1] = g / n
      out[i + 2] = b / n
    }
  }
  return { data: out, width, height }
}

/** A PNG or JPEG as a JPEG light enough for a page and a link card. */
export function lightJpeg(data: Uint8Array): Uint8Array {
  const png = data[0] === 0x89 && data[1] === 0x50
  const jpg = data[0] === 0xff && data[1] === 0xd8
  if (!png && !jpg) throw new Error('The picture must be a PNG or a JPEG.')
  if (jpg && data.length <= KEEP_AS_IS) return data
  const pixels = png ? PNG.sync.read(Buffer.from(data)) : jpeg.decode(data, { useTArray: true, maxMemoryUsageInMB: 512 })
  return jpeg.encode(shrink(pixels), 82).data
}

async function keepPicture(userId: string, pageId: string, fileId: string): Promise<string> {
  const from = fileId.replace(/^r2:/, '')
  if (!PICTURE_FROM.some((p) => from.startsWith(`${p}/${userId}/`))) throw new Error(`${fileId} is not one of their pictures.`)
  const o = await getObject(from)
  if (!o) throw new Error(`${fileId} is no longer stored.`)
  // "-made-" marks a picture Impulse drew, which the page says under it; a photo of theirs gets no such line.
  const key = `pages/${pageId}-${from.startsWith('images/') ? 'made' : 'photo'}-${randomBytes(4).toString('hex')}.jpg`
  await putObject(key, lightJpeg(o.data), 'image/jpeg')
  return key
}

// ---- Making and changing --------------------------------------------------------

export type PageOptions = {
  isPublic?: boolean
  /** One sentence for the link's card. */
  summary?: string
  /** A stored picture's id (one Impulse made, or one they sent), shown at the top and on the card. */
  image?: string
  /** A first name or a group's name, shown as "Made for …". */
  madeFor?: string
}

export const pages = {
  async create(userId: string, title: string, html: string, o: PageOptions = {}): Promise<{ id: string; url: string }> {
    const id = randomBytes(6).toString('base64url')
    const r2Key = `pages/${id}.html`
    const imageKey = o.image ? await keepPicture(userId, id, o.image) : null
    await putObject(r2Key, html, 'text/html; charset=utf-8')
    await orm().insert(table).values({ id, userId, title, isPublic: !!o.isPublic, r2Key, summary: o.summary?.trim() || null, imageKey, madeFor: o.madeFor?.trim() || null })
    return { id, url: pageLink({ id, title }) }
  },
  async update(userId: string, id: string, f: { title?: string; html?: string } & PageOptions): Promise<{ url: string }> {
    const [page] = await orm().select().from(table).where(and(eq(table.id, id), eq(table.userId, userId)))
    if (!page) throw new Error(`no page ${id}`)
    const imageKey = f.image ? await keepPicture(userId, id, f.image) : undefined
    if (f.html !== undefined) await putObject(page.r2Key, f.html, 'text/html; charset=utf-8')
    await orm()
      .update(table)
      .set({
        ...(f.title ? { title: f.title } : {}),
        ...(f.isPublic !== undefined ? { isPublic: f.isPublic } : {}),
        ...(f.summary !== undefined ? { summary: f.summary.trim() || null } : {}),
        ...(imageKey ? { imageKey } : {}),
        ...(f.html !== undefined || imageKey ? { version: sql`${table.version} + 1` } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(table.id, id), eq(table.userId, userId)))
    if (imageKey && page.imageKey) await deleteObject(page.imageKey).catch(() => {})
    return { url: pageLink({ id, title: f.title ?? page.title }) }
  },
  byId: async (id: string): Promise<PageRow | undefined> => (await orm().select().from(table).where(eq(table.id, id)))[0],
  list: (userId: string) => orm().select().from(table).where(eq(table.userId, userId)).orderBy(desc(table.updatedAt)).limit(30),
  /** Storage keys of a person's pages and their pictures (to erase them with the account). */
  keys: async (userId: string) => (await orm().select({ k: table.r2Key, i: table.imageKey }).from(table).where(eq(table.userId, userId))).flatMap((r) => (r.i ? [r.k, r.i] : [r.k])),
  /** What is stored for a page: the agent's HTML (see `bodyOf`), to be shown with `render`. */
  async html(page: PageRow): Promise<string | undefined> {
    const o = await getObject(page.r2Key)
    return o ? new TextDecoder().decode(o.data) : undefined
  },
}

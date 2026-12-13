// Generated pages (R13): itineraries, comparisons, guides, plans, dashboards.
// What the agent wrote lives in R2; the row says who owns it, whether it is
// public, and what its link's card shows. A page is edited in place: same
// link, new version. The look is put on when the page is opened, so every
// page, old or new, gets the current design.
import { LIGHT, alpha } from '../../shared/tokens.ts'
import { createHash, randomBytes } from 'node:crypto'
import { and, desc, eq, lt, sql } from 'drizzle-orm'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { config } from '../config.ts'
import { orm } from '../db/pool.ts'
import { pages as table } from '../db/schema.ts'
import { deleteObject, getObject, headObject, listKeys, putObject } from '../storage/r2.ts'
import { mediaSignature, mediaUrl } from '../storage/media.ts'
import { appLink } from '../agent/outbox.ts'
import { pageLink } from '../web/hosts.ts'
import { identities, messages, users, type User } from '../db/repo.ts'
import { numbers, numbersFor, textedMessagesLine } from '../gateway/numbers.ts'
import { arrange, bookLink, bookText, dayStart, GUIDE_CSS, mapOf, readStart, renderGuide, stamp, stayDates, type Draft, type Guide, type GuideOption, type Reach } from './guide.ts'
import type { Listing } from '../agent/listing.ts'
import { findPlace, keptTile, metresBetween } from '../place/osm.ts'
import { drawMap, type TileSource } from './staticmap.ts'
import { DATA_LIMITS, helperScript, pageChanged, type Entered } from './store.ts'
import { DOC_CSS, docRefused, renderDoc } from './doc.ts'
import { fromAccount, readDoc, type Doc } from '../../shared/doc.ts'

export type PageRow = typeof table.$inferSelect

/** The most docs Impulse makes for one person unasked in a day. Past it, it offers one instead. */
export const DOCS_UNASKED_A_DAY = 4

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)

/** How to write a page, said once to every agent that makes one. */
export const PAGE_GUIDE = `html is the body only, written to be read on a phone: no <h1> and no styling of the page as a whole (the title, the look, who it is for and the date are added). A <script>, with the few styles it needs, only when the page has to do something: a calculator, a splitter, a checklist that ticks. Open with <p class="lede">: one or two sentences on what this is and what you assumed. Then <h2> sections. For anything day by day or step by step, one block per day or step: <section><p class="eyebrow">Day 1</p><h3>Monday</h3><dl><dt>Breakfast</dt><dd>…</dd></dl></section>. Lists for tips and habits. <div class="note"><b>Before you start</b> …</div> for what the page is not and what you did not know. A <table> only to compare things side by side or when they ask for one, with at most 4 short columns. summary is one sentence about the page, shown on the card the link gets in chat. `
  + 'When people will fill it in together (a checklist to tick, a trip splitter that says who owes whom, a poll, a sign-up sheet, who brings what), make it a page they fill in: anyone who can open it enters things, everyone sees the same within seconds, and you read it back with read_page_data. '
  + 'Its script uses window.impulse: impulse.watch(fn) calls fn(data) now and whenever anyone changes it; impulse.save({key: value}) saves those keys (null removes one); impulse.id() makes a key for a new row; impulse.canEdit is false when the page is locked, so show it read-only then. data is one object. Use buttons with click handlers and no <form>: the page runs in a box that cannot submit one. '
  + 'Give each thing people change its own key (item-3: true, e-<id>: {what, amount, paid, for}), never a whole list under one key, so two people editing at once never undo each other. '
  + `Anyone with the link writes these values, so draw them with textContent or createElement, never innerHTML. A page holds at most ${DATA_LIMITS.bytes / 1024} KB. When you change such a page keep its keys, so what was entered stays. Make it public when others will fill it in.`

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
:root{--ink:${LIGHT.ink};--soft:${LIGHT.inkSoft};--faint:${LIGHT.inkFaint};--paper:${LIGHT.paper};--mist:${LIGHT.mist};--line:${LIGHT.line};--sans:Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;--serif:Newsreader,ui-serif,Georgia,serif}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 var(--sans);overflow-wrap:break-word}
.top>div,main,body>footer{max-width:720px;margin:0 auto;padding-left:22px;padding-right:22px}
.top{position:sticky;top:0;z-index:5;background:${alpha(LIGHT.paper, 0.9)};-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border-bottom:1px solid var(--line);color:var(--soft);font-size:13px}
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
  const picture = page.imageKey ? mediaUrl(page.imageKey) : appLink('/brand/page-card.png?v=2')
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

export interface RenderOptions {
  timeZone?: string
  /** Replaces the top picture's link (a PDF is made from a file, with the picture inside it). */
  picture?: string
  /** Replaces the links of a guide's pictures and map, the same way. */
  pictures?: (key: string) => string
  owner?: boolean
  signIn?: string
  /** Where the owner talks to Impulse, for a guide's Book links. Without it a guide has none (a PDF). */
  reach?: Reach
  /** Replaces the address of a guide's map (a PDF is printed with the map inside it); null for no map. */
  map?: string | null
  now?: Date
  /** What was entered on the page, the owner's token when it is theirs, and whether this viewer may change it. */
  entered?: { entered: Entered; token?: string; canEdit: boolean; live?: boolean }
}

/**
 * The page as it is opened: the agent's HTML in Impulse's look, with the title, who it is for, the day it was
 * made, the picture, and the tags a chat app reads for the link's card. A guide is drawn from its data instead.
 */
export function render(page: PageRow, stored: string, o: RenderOptions = {}): string {
  if (page.kind === 'guide') return renderGuidePage(page, JSON.parse(stored) as Guide, o)
  if (page.kind === 'doc') {
    const body = renderDoc(JSON.parse(stored) as Doc, page.title)
    return shell(page, body, body, o, { css: DOC_CSS })
  }
  const { body: raw, whole } = bodyOf(stored)
  // A whole document the agent wrote keeps its own look; it still gets a card.
  const helper = o.entered ? helperScript(page.id, o.entered.entered, o.entered) : ''
  if (whole) {
    if (/<\/head>/i.test(raw)) return raw.replace(/<\/head>/i, () => `${cardTags(page, '')}${helper}</head>`)
    // Before anything of the page's own, but after its doctype, which must stay first.
    return helper ? raw.replace(/^(\s*<!doctype[^>]*>)?/i, (d) => `${d}${helper}`) : raw
  }
  let body = raw.replace(/<table\b/gi, '<div class="scroll"><table').replace(/<\/table>/gi, '</table></div>')
  if (!/<h1\b/i.test(body)) body = `<h1>${esc(page.title)}</h1>${body}`
  if (page.imageKey) {
    const made = page.imageKey.includes('-made-')
    body = withPicture(body, `<figure><img src="${o.picture ?? mediaUrl(page.imageKey)}" alt="">${made ? '<figcaption>Illustrative picture, made by Impulse.</figcaption>' : ''}</figure>`)
  }
  return shell(page, body, raw, o, { script: STACK, head: helper })
}

/**
 * A guide's page. Four things are known only now: how old its prices are, the owner's app for the Book links,
 * the signed links of its pictures, and whether its dates have passed. It runs no script.
 */
function renderGuidePage(page: PageRow, g: Guide, o: RenderOptions): string {
  const now = o.now ?? new Date()
  const body = renderGuide(g, page.title, {
    now,
    passed: !!page.publicUntil && now >= page.publicUntil,
    picture: o.pictures ?? mediaUrl,
    ...(o.reach ? { book: (x) => bookLink(o.reach!, page.id, g, x) } : {}),
    ...(mapOf(g) && o.map !== null ? { map: o.map ?? mapLink(page.id, g) } : {}),
  })
  return shell(page, body, body, o, { css: GUIDE_CSS })
}

/**
 * A guide's map picture, at the app's own address: made the first time it is asked for, then kept. It is signed
 * like a stored file's link, since only a page that may be opened carries it, and it names the points it is
 * drawn from, so a guide whose stays move gets a new picture rather than a browser's old one.
 */
export function mapLink(id: string, g: Guide): string {
  const m = mapOf(g)!
  return appLink(`/p/${encodeURIComponent(id)}/map?v=${pointsHash(m.points)}&s=${mediaSignature(`pages/${id}/map`)}`)
}
const pointsHash = (points: Array<{ lat: number; lon: number }>) => createHash('sha256').update(JSON.stringify(points)).digest('hex').slice(0, 12)
/** Where a guide's map is kept once made: one picture for each set of points. */
const mapKey = (id: string, g: Guide): string | undefined => {
  const m = mapOf(g)
  return m ? `pages/${id}/map-${pointsHash(m.points)}.jpg` : undefined
}

/** Impulse's look around a page's body: the header with who it is for and Share, and the footer. */
function shell(page: PageRow, body: string, about: string, o: RenderOptions, extra: { css?: string; script?: string; head?: string }): string {
  const made = day(page.createdAt, o.timeZone)
  const changed = page.version > 1 && day(page.updatedAt, o.timeZone) !== made ? `, updated ${day(page.updatedAt, o.timeZone)}` : ''
  const who = [page.madeFor ? `Made for ${esc(page.madeFor)}` : '', day(page.createdAt, o.timeZone, false)].filter(Boolean).join(' · ')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(page.title)}</title><meta name="robots" content="noindex"><link rel="icon" href="${appLink('/brand/impulse-tab.svg')}" type="image/svg+xml">${cardTags(page, about)}
<style>${CSS(appLink('/fonts'))}${extra.css ?? ''}</style>${extra.head ?? ''}</head><body>
<header class="top"><div><a href="${config.siteUrl}"><img src="${appLink('/brand/impulse-logotype-ink.svg')}" alt="Impulse"></a><span>${who}${o.owner ? `<a class="share" href="/p/${page.id}/share">Share</a>` : o.signIn ? `<a class="share" href="${esc(o.signIn)}">Sign in</a>` : ''}</span></div></header>
<main>${body}</main>
<footer>Made by <a href="${config.siteUrl}">Impulse</a> on ${made}${changed}.</footer>${extra.script ? `<script>${extra.script}</script>` : ''}</body></html>`
}

/**
 * A page in Impulse's look that is not one of the pages table's: a task's read-only page, opened from a link in a chat
 * app (pages/views.ts). The same header and type as every page, with no Share and no card tags.
 */
export function lookPage(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex"><link rel="icon" href="${appLink('/brand/impulse-tab.svg')}" type="image/svg+xml">
<style>${CSS(appLink('/fonts'))}${DOC_CSS}</style></head><body>
<header class="top"><div><a href="${config.siteUrl}"><img src="${appLink('/brand/impulse-logotype-ink.svg')}" alt="Impulse"></a><span></span></div></header>
<main>${body}</main>
<footer>Made by <a href="${config.siteUrl}">Impulse</a>.</footer></body></html>`
}

/**
 * Where the owner talks to Impulse, for a guide's Book links: the app they chose, else the one they use most,
 * else the one they signed up on. Worked out when the page is opened, since they may have moved since it was made.
 */
export async function reachOf(userId: string): Promise<Reach | undefined> {
  const user = await users.byId(userId)
  if (!user) return undefined
  const channel = user.channelChoice ?? (await messages.mainChannel(userId)) ?? user.homeChannel ?? 'app'
  // The Messages number as Settings shows it to this person: on a shared trial line, only once a text of theirs
  // has arrived on it. (An identity's agentAddr is a Linq chat id, not a number to text.)
  const n = numbersFor(await numbers(), await textedMessagesLine(userId, await identities.forUser(userId)))
  const imessage = n.imessage
  return {
    channel,
    ...(n.whatsapp ? { whatsapp: n.whatsapp } : {}),
    ...(imessage ? { imessage } : {}),
    ...(n.telegram ? { telegram: n.telegram } : {}),
    ...(config.twilio.from ? { sms: config.twilio.from } : {}),
    ...(user.agentEmail ? { email: user.agentEmail } : {}),
    app: config.publicUrl,
  }
}

// ---- The picture ----------------------------------------------------------------

const PICTURE_WIDTH = 1200
/** Chat apps skip a card picture that is too heavy; a JPEG this size stays well under what they take. */
const KEEP_AS_IS = 500 * 1024
/** Whose files may become a page's picture: ones made for this person or sent by them. */
const PICTURE_FROM = ['images', 'inbound', 'shots', 'files']

/** Shrinks RGBA pixels to `most` across (each new pixel is the average of the ones it covers), on white. */
function shrink(src: { data: Uint8Array; width: number; height: number }, most = PICTURE_WIDTH): { data: Buffer; width: number; height: number } {
  const width = Math.min(src.width, most)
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

/** A PNG or JPEG as a JPEG light enough for a page and a link card, at most `width` across. */
export function lightJpeg(data: Uint8Array, width = PICTURE_WIDTH): Uint8Array {
  const png = data[0] === 0x89 && data[1] === 0x50
  const jpg = data[0] === 0xff && data[1] === 0xd8
  if (!png && !jpg) throw new Error('The picture must be a PNG or a JPEG.')
  if (jpg && data.length <= KEEP_AS_IS && width === PICTURE_WIDTH) return data
  const pixels = png ? PNG.sync.read(Buffer.from(data)) : jpeg.decode(data, { useTArray: true, maxMemoryUsageInMB: 512 })
  return jpeg.encode(shrink(pixels, width), 82).data
}

/**
 * The mark an image Impulse made from one of the person's photos carries (edit_image), so it is still known as
 * their photo: a retouched picture of them is as private as the original.
 */
export const FROM_PHOTO = { from: 'photo' }

/** Whether a stored file is the person's own photo: one they sent, a screenshot or file of theirs, or one changed from those. */
const photoFrom = (key: string, meta: Record<string, string> | undefined) => !key.startsWith('images/') || meta?.from === FROM_PHOTO.from

/** Whether a picture given to make_page or edit_page (a stored file id) is one of the person's own photos. */
export async function isOwnPhoto(fileId: string): Promise<boolean> {
  const key = fileId.replace(/^r2:/, '')
  return !key.startsWith('images/') || photoFrom(key, (await headObject(key).catch(() => undefined))?.meta)
}

/** Whether a page's kept picture is one of the person's own photos (the name keepPicture gave it says so). */
export const ownPhotoOn = (imageKey: string | null | undefined): boolean => !!imageKey && /-photo-[0-9a-f]{8}\.jpg$/.test(imageKey)

async function keepPicture(userId: string, pageId: string, fileId: string): Promise<string> {
  const from = fileId.replace(/^r2:/, '')
  if (!PICTURE_FROM.some((p) => from.startsWith(`${p}/${userId}/`))) throw new Error(`${fileId} is not one of their pictures.`)
  const o = await getObject(from)
  if (!o) throw new Error(`${fileId} is no longer stored.`)
  // "-made-" marks a picture Impulse drew, which the page says under it; a photo of theirs gets no such line, and
  // is kept off a public page without their yes (agent/tools.ts make_page).
  const key = `pages/${pageId}-${photoFrom(from, o.meta) ? 'photo' : 'made'}-${randomBytes(4).toString('hex')}.jpg`
  await putObject(key, lightJpeg(o.data), 'image/jpeg')
  return key
}

// ---- A guide's places and map -----------------------------------------------------

/** A stay found by name must be this close to the others, or it is some other place of the same name. */
const NEAR_ENOUGH = 15_000

type Placed = Omit<GuideOption, 'n'>
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

/**
 * Where each stay is: from its own page, else from the guide this replaces (the same listing), else by its name
 * near the others, and only if that is within 15 km of them. The public place the distances are measured from
 * is found the same way. A stay that cannot be placed is left off the map and says so.
 */
async function locate(userId: string, d: Draft, options: Placed[], old: Guide | undefined): Promise<{ options: Placed[]; anchor?: Guide['anchor'] }> {
  const out = options.map((o) => {
    if (o.lat !== undefined) return o
    const was = old?.options.find((b) => b.link === o.link && b.lat !== undefined)
    return was ? { ...o, lat: was.lat!, lon: was.lon! } : o
  })
  let anchor: Guide['anchor'] = d.anchor ? (old?.anchor?.name === d.anchor && old.anchor.lat !== undefined ? old.anchor : { name: d.anchor }) : undefined
  const known = out.filter((o) => o.lat !== undefined && o.lon !== undefined)
  const missing = out.some((o) => o.lat === undefined) || (anchor && anchor.lat === undefined)
  if (!missing) return { options: out, ...(anchor ? { anchor } : {}) }
  // What a place found by name is judged against: the middle of the stays placed from their own pages, else the town.
  const ref = known.length ? { lat: median(known.map((o) => o.lat!)), lon: median(known.map((o) => o.lon!)) } : await findPlace(userId, d.place)
  if (!ref) return { options: out, ...(anchor ? { anchor } : {}) }
  const near = async (words: string) => {
    const p = await findPlace(userId, words, ref).catch(() => undefined)
    return p && metresBetween(p, ref) <= NEAR_ENOUGH ? p : undefined
  }
  if (anchor && anchor.lat === undefined) anchor = { name: anchor.name, ...(await near(`${anchor.name}, ${d.place}`)) }
  for (const [k, o] of out.entries()) {
    if (o.lat !== undefined) continue
    const p = await near(`${o.name}, ${o.area ? `${o.area}, ` : ''}${d.place}`)
    if (p) out[k] = { ...o, ...p }
  }
  return { options: out, ...(anchor ? { anchor } : {}) }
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
  /** Made when Impulse spoke first: private, and its link carries no title. */
  madeUnasked?: boolean
}

export const pages = {
  async create(userId: string, title: string, html: string, o: PageOptions = {}): Promise<{ id: string; url: string; imageKey: string | null }> {
    const id = randomBytes(6).toString('base64url')
    const r2Key = `pages/${id}.html`
    const imageKey = o.image ? await keepPicture(userId, id, o.image) : null
    await putObject(r2Key, html, 'text/html; charset=utf-8')
    await orm().insert(table).values({ id, userId, title, isPublic: !!o.isPublic && !o.madeUnasked, r2Key, summary: o.summary?.trim() || null, imageKey, madeFor: o.madeFor?.trim() || null, madeUnasked: !!o.madeUnasked })
    return { id, url: pageLink({ id, title, madeUnasked: !!o.madeUnasked }), imageKey }
  },
  async update(userId: string, id: string, f: { title?: string; html?: string; dataLocked?: boolean } & PageOptions): Promise<{ url: string; imageKey: string | null; title: string }> {
    const [page] = await orm().select().from(table).where(and(eq(table.id, id), eq(table.userId, userId)))
    if (!page) throw new Error(`no page ${id}`)
    // A guide is data drawn by its own renderer: HTML written over it would lose its prices, times and Book links.
    if (page.kind === 'guide' && (f.html !== undefined || f.image)) throw new Error(`${id} is a hotel guide, drawn from its data. To change it, a task calls make_guide with its page_id.`)
    if (page.kind === 'doc' && f.html !== undefined) throw new Error(`${id} is a doc, drawn from its lines and their sources. Change it with edit_doc.`)
    const imageKey = f.image ? await keepPicture(userId, id, f.image) : undefined
    if (f.html !== undefined) await putObject(page.r2Key, f.html, 'text/html; charset=utf-8')
    await orm()
      .update(table)
      .set({
        ...(f.title ? { title: f.title } : {}),
        ...(f.isPublic !== undefined ? { isPublic: f.isPublic } : {}),
        ...(f.dataLocked !== undefined ? { dataLocked: f.dataLocked } : {}),
        ...(f.summary !== undefined ? { summary: f.summary.trim() || null } : {}),
        ...(imageKey ? { imageKey } : {}),
        ...(f.html !== undefined || imageKey ? { version: sql`${table.version} + 1` } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(table.id, id), eq(table.userId, userId)))
    if (imageKey && page.imageKey) await deleteObject(page.imageKey).catch(() => {})
    // Who may open it or change what is entered on it changed: its open streams hear at once.
    if (f.isPublic !== undefined || f.dataLocked !== undefined) pageChanged(id)
    // "Only me" means only them: a read-only link sent in a message stops opening it (pages/views.ts).
    if (f.isPublic === false) await (await import('./views.ts')).revokeViews(id)
    return { url: pageLink({ id, title: f.title ?? page.title, madeUnasked: page.madeUnasked }), imageKey: imageKey ?? page.imageKey, title: f.title ?? page.title }
  },
  /**
   * Makes a doc, or replaces one of theirs in place (same link) when `id` is given. Refused, with why, when it holds
   * what may not be kept (pages/doc.ts). One made unasked is private, its link carries no title, and it counts
   * against the day's DOCS_UNASKED_A_DAY.
   */
  async saveDoc(userId: string, f: { title: string; doc: unknown; summary?: string; madeFor?: string; unasked?: boolean; sourceRef?: string; id?: string }): Promise<{ id: string; url: string } | { refused: string }> {
    const doc = readDoc(f.doc)
    if (typeof doc === 'string') return { refused: `Not made: ${doc}` }
    const title = f.title.trim().slice(0, 90)
    if (!title) return { refused: 'Not made: give it a title.' }
    const before = f.id ? await pages.byId(f.id) : undefined
    if (f.id && (!before || before.userId !== userId || before.kind !== 'doc')) return { refused: `There is no doc ${f.id} of theirs to change.` }
    const unasked = before ? before.madeUnasked : !!f.unasked
    const why = docRefused(doc, title, { unasked }) ?? (f.summary ? docRefused({ lede: f.summary, sections: [] }, title, { unasked }) : undefined)
    if (why) return { refused: why }
    if (!before && unasked) {
      const [{ n }] = await orm().select({ n: sql<number>`count(*)::int` }).from(table).where(and(eq(table.userId, userId), eq(table.madeUnasked, true), sql`${table.createdAt} > now() - interval '1 day'`))
      if (n >= DOCS_UNASKED_A_DAY) return { refused: `Not made: you have already made ${DOCS_UNASKED_A_DAY} docs for them unasked today. Offer it instead, and make it if they want it.` }
    }
    const id = before?.id ?? randomBytes(6).toString('base64url')
    const r2Key = `pages/${id}.json`
    await putObject(r2Key, JSON.stringify(doc), 'application/json')
    const summary = f.summary?.trim() || null
    const imported = fromAccount(doc) || !!before?.fromAccount
    if (before) {
      await orm().update(table).set({ title, summary, fromAccount: imported, ...(f.sourceRef ? { sourceRef: f.sourceRef } : {}), version: sql`${table.version} + 1`, updatedAt: new Date() }).where(and(eq(table.id, id), eq(table.userId, userId)))
    } else {
      await orm().insert(table).values({ id, userId, title, isPublic: false, r2Key, summary, kind: 'doc', madeUnasked: unasked, fromAccount: imported, sourceRef: f.sourceRef ?? null, madeFor: f.madeFor?.trim() || null })
    }
    return { id, url: pageLink({ id, title, madeUnasked: unasked }) }
  },
  /** A doc of theirs made for this calendar event, if there is one (pages_user_id_source_ref). */
  async docFor(userId: string, sourceRef: string): Promise<PageRow | undefined> {
    return (await orm().select().from(table).where(and(eq(table.userId, userId), eq(table.sourceRef, sourceRef), eq(table.kind, 'doc'))).limit(1))[0]
  },
  /**
   * True when the last two docs Impulse made unasked, each given a day to be opened, were never opened: someone who
   * does not read them is made no more until they open one (pages_unasked_created).
   */
  async unread(userId: string): Promise<boolean> {
    const last = await orm().select({ openedAt: table.openedAt }).from(table)
      .where(and(eq(table.userId, userId), eq(table.madeUnasked, true), sql`${table.createdAt} < now() - interval '1 day'`))
      .orderBy(desc(table.createdAt)).limit(2)
    return last.length === 2 && last.every((p) => !p.openedAt)
  },
  /** Notes the owner opened it: a doc made unasked that was read is kept like any page. */
  async opened(id: string): Promise<void> {
    await orm().update(table).set({ openedAt: sql`coalesce(${table.openedAt}, now())` }).where(and(eq(table.id, id), sql`${table.openedAt} IS NULL`))
  },
  /**
   * Makes a hotel guide, or replaces one in place (same link) when `id` is given. The options are put in the
   * priority's order and numbered, and each price is stamped with when it was read. Public by link until the
   * start of check-in day where the owner lives; it carries no name.
   */
  async saveGuide(user: Pick<User, 'id' | 'timeZone'>, d: Draft, o: { id?: string; now?: Date; listings?: Array<Listing | undefined> } = {}): Promise<{ id: string; url: string; guide: Guide }> {
    const now = o.now ?? new Date()
    const before = o.id ? await pages.byId(o.id) : undefined
    if (o.id && (!before || before.userId !== user.id || before.kind !== 'guide')) throw new Error(`There is no guide ${o.id} of theirs to replace.`)
    const old = before ? await pages.guide(before) : undefined
    const id = before?.id ?? randomBytes(6).toString('base64url')
    const times = stamp(d.options, old, now)
    // Each listing's picture is copied under the guide (pages/<id>/), where it is erased with the guide's owner.
    // A stay the guide it replaces already had (the same listing) keeps its picture: a run resumed from its notes
    // has no listing ids to give again.
    const placed = await Promise.all(d.options.map(async ({ listing: _l, ...x }, k) => {
      const l = o.listings?.[k]
      let photo: string | undefined
      if (l?.photo) {
        const got = await getObject(l.photo).catch(() => undefined)
        if (got) await putObject((photo = `pages/${id}/${l.photo.split('/').pop()}`), got.data, 'image/jpeg')
      }
      photo ??= old?.options.find((b) => b.link === x.link && b.photo)?.photo
      return { ...x, checkedAt: times[k]!, ...(photo ? { photo } : {}), ...(l?.lat !== undefined && l.lon !== undefined ? { lat: l.lat, lon: l.lon } : {}) }
    }))
    const located = await locate(user.id, d, placed, old)
    const anchor = located.anchor
    const { options, pick } = arrange({ priority: d.priority, ...(anchor ? { anchor } : {}) }, located.options, d.pick)
    const guide: Guide = { place: d.place, checkIn: d.checkIn, checkOut: d.checkOut, guests: d.guests, priority: d.priority, intro: d.intro, currency: d.currency, pick, ...(anchor ? { anchor } : {}), options }
    const r2Key = `pages/${id}.json`
    await putObject(r2Key, JSON.stringify(guide), 'application/json')
    const summary = d.summary ?? `${options.length} places to stay in ${d.place}, ${stayDates(d)}.`
    const publicUntil = dayStart(d.checkIn, user.timeZone)
    // The card a chat app draws for the link shows the pick.
    const imageKey = options[pick - 1]?.photo ?? options.find((x) => x.photo)?.photo ?? null
    if (before) {
      await orm().update(table).set({ title: d.title, summary, publicUntil, imageKey, version: sql`${table.version} + 1`, updatedAt: now }).where(and(eq(table.id, id), eq(table.userId, user.id)))
      // Pictures of options the new guide dropped.
      // (A map already made for the same points is kept: it is the new guide's map too.)
      const map = mapKey(id, guide)
      const kept = new Set([...options.flatMap((x) => (x.photo ? [x.photo] : [])), ...(map ? [map] : [])])
      for (const k of await listKeys(`pages/${id}/`).catch(() => [])) if (!kept.has(k)) await deleteObject(k).catch(() => {})
    } else {
      await orm().insert(table).values({ id, userId: user.id, title: d.title, isPublic: true, r2Key, summary, kind: 'guide', publicUntil, imageKey })
    }
    return { id, url: pageLink({ id, title: d.title }), guide }
  },
  /**
   * A guide's map picture: the one kept for its points, or made now from OpenStreetMap's tiles, through the
   * shared cache and the owner's daily tiles, and kept. Nothing when it cannot be made (the day's tiles are used
   * up, or the map cannot be reached).
   */
  async guideMap(page: PageRow, g: Guide, tiles: TileSource = (z, x, y) => keptTile(page.userId, z, x, y)): Promise<Uint8Array | undefined> {
    const key = mapKey(page.id, g)
    if (!key) return undefined
    const kept = await getObject(key).catch(() => undefined)
    if (kept) return kept.data
    const drawn = await drawMap(mapOf(g)!.points, tiles).catch((err) => (console.warn('[guide] map', String(err).slice(0, 160)), undefined))
    if (drawn) await putObject(key, drawn, 'image/jpeg')
    return drawn
  },
  /** A guide's data, as the task saved it and the server put it in order. */
  async guide(page: PageRow): Promise<Guide | undefined> {
    if (page.kind !== 'guide') return undefined
    const o = await getObject(page.r2Key)
    return o ? (JSON.parse(new TextDecoder().decode(o.data)) as Guide) : undefined
  },
  byId: async (id: string): Promise<PageRow | undefined> => (await orm().select().from(table).where(eq(table.id, id)))[0],
  /** Every one of a person's page ids (to erase what is kept under each with the account). */
  ids: async (userId: string): Promise<string[]> => (await orm().select({ id: table.id }).from(table).where(eq(table.userId, userId))).map((r) => r.id),
  list: (userId: string) => orm().select().from(table).where(eq(table.userId, userId)).orderBy(desc(table.updatedAt)).limit(30),
  /** Their docs changed in the last `days` days, newest first, for what a wake knows of its earlier work. */
  recentDocs: (userId: string, days = 7) => orm().select({ id: table.id, title: table.title, sourceRef: table.sourceRef, madeUnasked: table.madeUnasked, updatedAt: table.updatedAt }).from(table).where(and(eq(table.userId, userId), eq(table.kind, 'doc'), sql`${table.updatedAt} > now() - ${days} * interval '1 day'`)).orderBy(desc(table.updatedAt)).limit(10),
  /**
   * A person's files, newest first, a page at a time: `limit` of them changed before `before`. One more than asked
   * is read, to say whether there are more. Their rows are found by pages_user_id; one person has tens of them.
   */
  async page(userId: string, o: { before?: Date; limit: number }): Promise<{ rows: PageRow[]; more: boolean }> {
    const rows = await orm().select().from(table).where(and(eq(table.userId, userId), o.before ? lt(table.updatedAt, o.before) : undefined)).orderBy(desc(table.updatedAt), desc(table.id)).limit(o.limit + 1)
    return { rows: rows.slice(0, o.limit), more: rows.length > o.limit }
  },
  /** Storage keys of a person's pages and their pictures (to erase them with the account). */
  keys: async (userId: string) => (await orm().select({ k: table.r2Key, i: table.imageKey }).from(table).where(eq(table.userId, userId))).flatMap((r) => (r.i ? [r.k, r.i] : [r.k])),
  /** What is stored for a page: the agent's HTML (see `bodyOf`), to be shown with `render`. */
  async html(page: PageRow): Promise<string | undefined> {
    const o = await getObject(page.r2Key)
    return o ? new TextDecoder().decode(o.data) : undefined
  },
}

/**
 * A guide's Book button on Telegram starts the bot with "/start g<id>_<n>", since Telegram types nothing for
 * the person. This is the sentence the other apps type instead, so every booking reads the same. Only for the
 * person's own guide: anything else is left as it came.
 */
export async function bookingSaid(userId: string, text: string): Promise<string | undefined> {
  const s = readStart(text)
  if (!s) return undefined
  const page = await pages.byId(s.id)
  const g = page && page.userId === userId ? await pages.guide(page).catch(() => undefined) : undefined
  const o = g?.options.find((x) => x.n === s.n)
  return o ? bookText(g!, page!.id, o) : undefined
}

// Hotel guides, as Instinct makes them: the person says where they are going and what matters most, and gets
// a page of six or so places to stay shaped around that, each with a way to book it from their own chat.
//
// The task gathers the listings and writes the words. This file holds a guide's shape, checks what the task
// sent, puts the options in order and numbers them, and draws the page. What must not rest on the task is the
// server's: pictures are only our own copies, every price carries the time it was read, and an option's number
// is the same on its card, its pin, its Book link and in read_guide.
import { LIGHT } from '../../shared/tokens.ts'
import { chatLink } from '../gateway/numbers.ts'
import { metresBetween } from '../place/osm.ts'
import { placed } from './staticmap.ts'

export const PRIORITIES = ['location', 'cost', 'family', 'rating', 'balanced'] as const
export type Priority = (typeof PRIORITIES)[number]

export interface GuideOption {
  /** Its number on the card, the pin, the Book link and in read_guide: its place in the guide's order. */
  n: number
  name: string
  area?: string
  room: string
  sleeps?: number
  perNight: number
  total: number
  taxesIncluded: boolean
  rating?: number
  ratingOutOf?: number
  reviews?: number
  cancellation?: string
  facts: string[]
  why: string
  /** The listing on the site it was found on. */
  link: string
  site: string
  /** Our own copy of the listing's picture (a storage key under pages/<id>/). */
  photo?: string
  lat?: number
  lon?: number
  /** When its price was read on the site (ISO). */
  checkedAt: string
}

export interface Guide {
  place: string
  /** Days as YYYY-MM-DD. */
  checkIn: string
  checkOut: string
  guests: string
  priority: Priority
  intro: string
  currency: string
  /** The number of the option Impulse would book. */
  pick: number
  /** A public place the distances are measured from (never a private address). */
  anchor?: { name: string; lat?: number; lon?: number }
  options: GuideOption[]
}

/** Where the guide's pins sit on its map, worked out from the places alone. */
export interface GuideMap {
  /** Each option on the map, by its number, in percent of the picture's width and height. */
  pins: Array<{ n: number; x: number; y: number }>
  /** The public place the distances are measured from, when it is on the map. */
  anchor?: { x: number; y: number }
  /** The points the picture is drawn from, in order: the options on it, then the public place. */
  points: Array<{ lat: number; lon: number }>
}

/** The guide's map, when any stay has a place and they fit one picture. */
export function mapOf(g: Pick<Guide, 'options' | 'anchor'>): GuideMap | undefined {
  const on = g.options.filter((o) => o.lat !== undefined && o.lon !== undefined)
  if (!on.length) return undefined
  const spot = g.anchor?.lat !== undefined && g.anchor.lon !== undefined ? { lat: g.anchor.lat, lon: g.anchor.lon } : undefined
  const points = [...on.map((o) => ({ lat: o.lat!, lon: o.lon! })), ...(spot ? [spot] : [])]
  const at = placed(points)
  if (!at) return undefined
  return { pins: on.map((o, k) => ({ n: o.n, ...at[k]! })), ...(spot ? { anchor: at[on.length]! } : {}), points }
}

const DAY = 86_400_000
const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)

// ---- What the task sent ---------------------------------------------------------

/**
 * What the person reads carries no semicolon, no long dash and no colon (a time like 11:00 is a number, not
 * punctuation). Says which it found, for the task to write the line again.
 */
export function copyFault(s: string): string | undefined {
  if (s.includes(';')) return 'a semicolon'
  if (/—| – /.test(s)) return 'a long dash'
  if (/(?<!\d):|:(?!\d)/.test(s)) return 'a colon'
  return undefined
}

/** An option as the task sent it, before the server has put it in order and stamped it. */
export type DraftOption = Omit<GuideOption, 'n' | 'checkedAt' | 'photo' | 'lat' | 'lon'> & {
  /** What capture_listing kept of it (its picture and place), by the id it gave. */
  listing?: string
}
export interface Draft extends Omit<Guide, 'options' | 'pick' | 'anchor'> {
  title: string
  summary?: string
  anchor?: string
  /** The option Impulse would book, by its place in the list the task sent (from 1). */
  pick: number
  options: DraftOption[]
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const realDay = (d: string) => DATE.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d

/** A guide as make_guide received it, checked. Throws with what to fix, so the task can send it again. */
export function readGuide(i: Record<string, unknown>): Draft {
  const problems: string[] = []
  const text = (v: unknown, what: string, max: number, need = true): string | undefined => {
    const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
    if (!s) return void (need && problems.push(`${what} is missing`))
    if (s.length > max) problems.push(`${what} is longer than ${max} characters`)
    const fault = copyFault(s)
    if (fault) problems.push(`${what} has ${fault}: write it as plain sentences`)
    return s.slice(0, max)
  }
  const num = (v: unknown, what: string, need = true): number | undefined => {
    if (v === undefined || v === null || v === '') return void (need && problems.push(`${what} is missing`))
    const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''))
    if (!Number.isFinite(n) || n < 0) return void problems.push(`${what} must be a number`)
    return n
  }
  const title = text(i.title, 'title', 80)
  const place = text(i.place, 'place', 60)
  const guests = text(i.guests, 'guests', 80)
  const intro = text(i.intro, 'intro', 400)
  const summary = text(i.summary, 'summary', 200, false)
  const anchor = text(i.anchor, 'anchor', 80, false)
  const checkIn = String(i.check_in ?? '')
  const checkOut = String(i.check_out ?? '')
  if (!realDay(checkIn) || !realDay(checkOut)) problems.push('check_in and check_out must be days as YYYY-MM-DD')
  const nights = Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / DAY)
  if (realDay(checkIn) && realDay(checkOut) && !(nights >= 1 && nights <= 30)) problems.push('check_out must be 1 to 30 nights after check_in')
  const priority = PRIORITIES.find((p) => p === i.priority)
  if (!priority) problems.push(`priority must be one of ${PRIORITIES.join(', ')}`)
  const currency = String(i.currency ?? '').trim().toUpperCase()
  // One currency for the whole guide: the prices are compared and sorted against each other.
  try {
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error()
    new Intl.NumberFormat('en', { style: 'currency', currency })
  } catch {
    problems.push('currency must be one three-letter code for every price, like INR')
  }
  const raw = Array.isArray(i.options) ? (i.options as Array<Record<string, unknown>>) : []
  if (raw.length < 3 || raw.length > 8) problems.push('a guide has 3 to 8 options')
  const options: DraftOption[] = raw.slice(0, 8).map((o, k) => {
    const at = `option ${k + 1}`
    const facts = (Array.isArray(o.facts) ? o.facts : []).slice(0, 4).map((f, n) => text(f, `${at} fact ${n + 1}`, 60) ?? '').filter(Boolean)
    if (Array.isArray(o.facts) && o.facts.length > 4) problems.push(`${at} has more than 4 facts`)
    const link = String(o.link ?? '')
    let https = false
    try {
      https = new URL(link).protocol === 'https:'
    } catch {
      /* not a link at all */
    }
    if (!https) problems.push(`${at} link must be the listing's https address`)
    const rating = num(o.rating, `${at} rating`, false)
    const outOf = num(o.rating_out_of, `${at} rating_out_of`, rating !== undefined)
    if (rating !== undefined && outOf !== undefined && (![5, 10].includes(outOf) || rating > outOf)) problems.push(`${at} rating must be out of 5 or 10`)
    const perNight = num(o.per_night, `${at} per_night`) ?? 0
    const total = num(o.total, `${at} total`) ?? 0
    if (!(perNight > 0) || !(total > 0)) problems.push(`${at} needs its price a night and its total for the stay`)
    const sleeps = num(o.sleeps, `${at} sleeps`, false)
    const reviews = num(o.reviews, `${at} reviews`, false)
    const area = text(o.area, `${at} area`, 60, false)
    const cancellation = text(o.cancellation, `${at} cancellation`, 120, false)
    const listing = typeof o.listing === 'string' && o.listing.trim() ? o.listing.trim() : undefined
    if (listing && !/^[0-9a-f]{10}$/.test(listing)) problems.push(`${at} listing must be the id capture_listing gave`)
    return {
      name: text(o.name, `${at} name`, 80) ?? '',
      ...(area ? { area } : {}),
      room: text(o.room, `${at} room`, 80) ?? '',
      ...(sleeps ? { sleeps: Math.round(sleeps) } : {}),
      perNight,
      total,
      taxesIncluded: o.taxes_included === true,
      ...(rating !== undefined && outOf !== undefined ? { rating, ratingOutOf: outOf } : {}),
      ...(reviews ? { reviews: Math.round(reviews) } : {}),
      ...(cancellation ? { cancellation } : {}),
      facts,
      why: text(o.why, `${at} why`, 240) ?? '',
      link,
      site: text(o.site, `${at} site`, 30) ?? '',
      ...(listing ? { listing } : {}),
    }
  })
  const pick = Number(i.pick)
  if (!(Number.isInteger(pick) && pick >= 1 && pick <= options.length)) problems.push('pick must be the number of one of the options, counting from 1')
  if (problems.length) throw new Error(`The guide was not made. Fix these and call make_guide again: ${problems.join('. ')}.`)
  return { title: title!, ...(summary ? { summary } : {}), place: place!, checkIn, checkOut, guests: guests!, priority: priority!, intro: intro!, ...(anchor ? { anchor } : {}), currency, pick, options }
}

/**
 * The time each price was read. An option carried over from the guide it replaces, at the same room and the
 * same prices, keeps its time: it was not read again. Anything new or changed was read just now.
 */
export function stamp(options: DraftOption[], before: Guide | undefined, now: Date): string[] {
  const same = (a: DraftOption, b: DraftOption) => a.link === b.link && a.room === b.room && a.perNight === b.perNight && a.total === b.total
  return options.map((o) => before?.options.find((b) => same(o, b))?.checkedAt ?? now.toISOString())
}

// ---- The order --------------------------------------------------------------------

/** Metres from the place the distances are measured from, when both points are known. */
function away(g: Pick<Guide, 'anchor'>, o: Pick<GuideOption, 'lat' | 'lon'>): number | undefined {
  const a = g.anchor
  return a?.lat !== undefined && a.lon !== undefined && o.lat !== undefined && o.lon !== undefined ? metresBetween({ lat: a.lat, lon: a.lon }, { lat: o.lat, lon: o.lon }) : undefined
}

/**
 * The options in the order the priority asks for, numbered from 1. Location is nearest first, cost cheapest
 * for the stay first, rating best scored first, balanced Impulse's pick first; family keeps the task's own
 * order, which is best fit first. Ties, and options with nothing to sort by, keep the task's order.
 */
export function arrange<T extends Omit<GuideOption, 'n'>>(g: Pick<Guide, 'priority' | 'anchor'>, options: T[], pickGiven: number): { options: Array<T & { n: number }>; pick: number } {
  const last = Number.POSITIVE_INFINITY
  const key = (o: T, given: number): number => {
    switch (g.priority) {
      case 'location': return away(g, o) ?? last
      case 'cost': return o.total
      case 'rating': return o.rating !== undefined && o.ratingOutOf ? -(o.rating / o.ratingOutOf) : last
      case 'balanced': return given === pickGiven ? 0 : 1
      default: return 0
    }
  }
  const sorted = options.map((o, k) => ({ o, given: k + 1 })).sort((a, b) => key(a.o, a.given) - key(b.o, b.given) || a.given - b.given)
  return { options: sorted.map(({ o }, k) => ({ ...o, n: k + 1 })), pick: sorted.findIndex((s) => s.given === pickGiven) + 1 }
}

// ---- Words ----------------------------------------------------------------------

/** "₹9,800", "$180", "€95": whole units, in the way the currency's own people write it. */
export function money(amount: number, currency: string): string {
  const where: Record<string, string> = { INR: 'en-IN', USD: 'en-US', CAD: 'en-CA', AUD: 'en-AU' }
  return new Intl.NumberFormat(where[currency] ?? 'en-GB', { style: 'currency', currency, maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(Math.round(amount))
}

/** "12 to 15 Dec", or "30 Dec to 2 Jan" across months. */
export function stayDates(g: Pick<Guide, 'checkIn' | 'checkOut'>): string {
  const f = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))
  return g.checkIn.slice(0, 7) === g.checkOut.slice(0, 7) ? `${f(g.checkIn, { day: 'numeric' })} to ${f(g.checkOut, { day: 'numeric', month: 'short' })}` : `${f(g.checkIn, { day: 'numeric', month: 'short' })} to ${f(g.checkOut, { day: 'numeric', month: 'short' })}`
}

export const nightsOf = (g: Pick<Guide, 'checkIn' | 'checkOut'>) => Math.round((Date.parse(g.checkOut) - Date.parse(g.checkIn)) / DAY)
const plural = (n: number, one: 'minute' | 'hour' | 'day') => (n === 1 ? `${one === 'hour' ? 'an' : 'a'} ${one}` : `${n} ${one}s`)
const nightsWord = (n: number) => `${n} night${n === 1 ? '' : 's'}`

/** How long ago a price was read: "just now", "an hour ago", "3 days ago". */
export function ago(then: Date, now: Date): string {
  const s = Math.max(0, now.getTime() - then.getTime()) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${plural(Math.floor(s / 60), 'minute')} ago`
  if (s < 86400) return `${plural(Math.floor(s / 3600), 'hour')} ago`
  return `${plural(Math.floor(s / 86400), 'day')} ago`
}

/** "1.2 km", "650 m". */
function distance(m: number): string {
  return m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

/** What a Book link types into the person's chat, the same on every channel: "Book option 3 from my Udaipur guide, Lakend family room (guide K7f2Qa_x)". */
export function bookText(g: Pick<Guide, 'place'>, id: string, o: Pick<GuideOption, 'n' | 'name' | 'room'>): string {
  return `Book option ${o.n} from my ${g.place} guide, ${o.name} ${lowerFirst(o.room)} (guide ${id})`
}

/** Telegram cannot type a message for the person, only start the bot with a code: "g<page id>_<option>". */
export const startCode = (id: string, n: number) => `g${id}_${n}`
/** The page and option in "/start g<id>_<n>". A page id is always 8 characters and may hold "_" and "-". */
export function readStart(text: string): { id: string; n: number } | undefined {
  const m = /^\/start\s+g([A-Za-z0-9_-]{8})_(\d{1,2})\s*$/.exec(text.trim())
  return m ? { id: m[1]!, n: Number(m[2]) } : undefined
}

/** Where the person talks to Impulse, and the addresses that reach it there. */
export interface Reach {
  channel: string
  whatsapp?: string
  imessage?: string
  sms?: string
  telegram?: string
  /** The address they write to Impulse at. */
  email?: string
  /** The app's own address. */
  app: string
}

/**
 * The Book link for an option: it opens the person's own chat with Impulse with the request typed in, on the
 * app they use. A page can do no more than a link, so the booking itself happens in that chat. WhatsApp,
 * Messages and email can carry the words; Telegram only a start code, which inbound.ts turns into the same words.
 */
export function bookLink(r: Reach, id: string, g: Pick<Guide, 'place'>, o: Pick<GuideOption, 'n' | 'name' | 'room'>): string | undefined {
  const text = bookText(g, id, o)
  const say = encodeURIComponent(text)
  switch (r.channel) {
    case 'whatsapp':
    case 'imessage':
      return chatLink(r.channel, { ...(r.whatsapp ? { whatsapp: r.whatsapp } : {}), ...(r.imessage ? { imessage: r.imessage } : {}) }, undefined, text)
    case 'telegram':
      return chatLink('telegram', r.telegram ? { telegram: r.telegram } : {}, startCode(id, o.n))
    case 'sms':
      return r.sms ? `sms:${r.sms}&body=${say}` : undefined
    case 'email':
      return r.email ? `mailto:${r.email}?subject=${encodeURIComponent(`Book option ${o.n}`)}&body=${say}` : undefined
    case 'app':
      return `${r.app.replace(/\/$/, '')}/chat?draft=${say}`
    default:
      return undefined
  }
}

/** The guide as the task reads it back (read_guide) and keeps in its notes: every option with its number and link. */
export function guideText(g: Guide, id: string, now = new Date()): string {
  const nights = nightsOf(g)
  return [
    `Guide ${id}: ${g.place}, ${g.checkIn} to ${g.checkOut} (${nights} night${nights === 1 ? '' : 's'}), ${g.guests}. Priority ${g.priority}. Pick option ${g.pick}.`,
    ...g.options.map((o) => `${o.n}. ${o.name}, ${o.room}${o.sleeps ? `, sleeps ${o.sleeps}` : ''}. ${money(o.perNight, g.currency)} a night, ${money(o.total, g.currency)} total ${o.taxesIncluded ? 'with' : 'before'} taxes, read ${ago(new Date(o.checkedAt), now)}.${o.cancellation ? ` ${o.cancellation}.` : ''} On ${o.site}: ${o.link}`),
  ].join('\n')
}

// ---- The page ---------------------------------------------------------------------

export interface GuideView {
  now: Date
  /** Check-in day has come: the Book buttons go and the page says so. */
  passed: boolean
  /** A picture we keep, as an address the page can load: a signed link, or the picture itself inside a PDF. */
  picture: (key: string) => string
  /** The Book link for an option, opening the owner's own chat with Impulse. None in a PDF. */
  book?: (o: GuideOption) => string | undefined
  /** The map's picture, made when it is first asked for. Without it the guide has no map. */
  map?: string
}

export const GUIDE_CSS = `
.trip{color:var(--soft);font-size:15px;margin:-6px 0 6px}
.checked{color:var(--faint);font-size:13px;margin:0 0 22px}
.stays{display:grid;gap:16px;margin:0 0 28px}
.stay{border:1px solid var(--line);border-radius:18px;background:#fff;overflow:hidden;scroll-margin-top:72px}
.stay .ph{position:relative;aspect-ratio:3/2;background:var(--mist)}
.stay .ph img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:0}
.stay .num,.pin{display:inline-flex;align-items:center;justify-content:center;min-width:28px;height:28px;padding:0 8px;border-radius:999px;background:var(--ink);color:#fff;font:600 14px/1 var(--sans);text-decoration:none}
.stay .ph .num{position:absolute;left:12px;top:12px}
.stay .tags{position:absolute;right:12px;top:12px;display:flex;gap:6px}
.tag{display:inline-block;border-radius:999px;padding:5px 11px;background:#fff;color:var(--ink);font-size:12px;font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.18)}
.tag.pick{background:${LIGHT.good};color:#fff}
.stay .in{padding:16px 18px 18px}
.stay .in>.num{float:right;margin-left:10px}
.stay h3{margin:0 0 2px}
.stay .area{color:var(--soft);font-size:14px;margin:0 0 10px}
.stay .head{font-weight:600;margin:0 0 8px}
.stay .price{margin:0 0 4px}
.stay .meta,.stay .age{color:var(--soft);font-size:14px;margin:0 0 8px}
.stay .age{color:var(--faint);font-size:13px}
.stay ul{margin:8px 0 10px;padding-left:20px;font-size:15px}.stay li{margin:3px 0}
.stay .why{margin:0 0 8px}
.stay .cancel{font-size:14px;color:var(--soft);margin:0 0 14px}
.stay .acts{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.stay .book{display:inline-flex;align-items:center;height:42px;padding:0 20px;border-radius:999px;background:var(--ink);color:#fff;font-weight:600;font-size:15px;text-decoration:none}
.stay .site{font-size:14px;color:var(--soft)}
.stay .tell{font-size:14px;color:var(--soft);margin:0}
@media(min-width:640px){.stay{display:grid;grid-template-columns:42% 1fr}.stay .ph{aspect-ratio:auto;min-height:100%}}
.map{margin:0 0 24px}.map .frame{position:relative;border:1px solid var(--line);border-radius:16px;overflow:hidden;background:var(--mist)}
.map .frame img{display:block;width:100%;height:auto;border-radius:0}
.map .pin{position:absolute;transform:translate(-50%,-50%);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)}
.map .pin.pick{background:${LIGHT.good}}.map .spot{background:${LIGHT.bad};font-size:13px}
@media(max-width:600px){.map .pin{min-width:22px;height:22px;padding:0 6px;font-size:12px}}
.map figcaption{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;font-size:12px;color:var(--faint);margin-top:8px}
.map figcaption a{color:inherit}
@media(min-width:720px){.map.big{margin-left:-22px;margin-right:-22px}}
@media print{.stay{break-inside:avoid}.stay .acts{display:none}.map{break-inside:avoid}}
`

/** The line that matters most for this guide's priority, shown first on each card. */
function headline(g: Guide, o: GuideOption): string | undefined {
  const m = away(g, o)
  switch (g.priority) {
    case 'location': return m !== undefined ? `${distance(m)} from ${g.anchor!.name} in a straight line` : undefined
    case 'cost': return `${money(o.total, g.currency)} for ${nightsWord(nightsOf(g))} ${o.taxesIncluded ? 'with' : 'before'} taxes`
    case 'family': return o.sleeps ? `Sleeps ${o.sleeps}` : undefined
    case 'rating': return o.rating !== undefined ? rating(o) : undefined
    default: return undefined
  }
}

function rating(o: GuideOption): string {
  return `${o.rating} out of ${o.ratingOutOf}${o.reviews ? ` from ${o.reviews.toLocaleString('en-GB')} review${o.reviews === 1 ? '' : 's'}` : ''}`
}

function card(g: Guide, o: GuideOption, v: GuideView, shownAge: string, cheapest: number, map: GuideMap | undefined): string {
  const head = headline(g, o)
  const stay = `${money(o.total, g.currency)} for ${nightsWord(nightsOf(g))} ${o.taxesIncluded ? 'with' : 'before'} taxes`
  const price = g.priority === 'cost' ? `<b>${money(o.perNight, g.currency)} a night</b>` : `<b>${money(o.perNight, g.currency)} a night</b>, ${stay}`
  const m = away(g, o)
  const meta = [
    g.priority !== 'rating' && o.rating !== undefined ? rating(o) : '',
    g.priority !== 'location' && m !== undefined ? `${distance(m)} from ${g.anchor!.name} in a straight line` : '',
    map && !map.pins.some((p) => p.n === o.n) ? 'Not on the map' : '',
  ].filter(Boolean)
  const age = ago(new Date(o.checkedAt), v.now)
  const tags = [o.n === g.pick ? '<span class="tag pick">My pick</span>' : '', g.priority === 'cost' && o.n === cheapest ? '<span class="tag">Cheapest</span>' : ''].join('')
  const link = !v.passed ? v.book?.(o) : undefined
  const acts = [
    link ? `<a class="book" href="${esc(link)}">Book this</a>` : '',
    `<a class="site" href="${esc(o.link)}" target="_blank" rel="noopener noreferrer">See it on ${esc(o.site)}</a>`,
  ].join('')
  return `<article class="stay" id="o${o.n}">`
    + (o.photo ? `<div class="ph"><img src="${esc(v.picture(o.photo))}" alt="${esc(o.name)}" loading="lazy"><span class="num">${o.n}</span>${tags ? `<span class="tags">${tags}</span>` : ''}</div>` : '')
    + `<div class="in">${o.photo ? '' : `<span class="num">${o.n}</span>`}<h3>${esc(o.name)}</h3>${o.area ? `<p class="area">${esc(o.area)}</p>` : ''}`
    + (!o.photo && tags ? `<p>${tags}</p>` : '')
    + (head ? `<p class="head">${esc(head)}</p>` : '')
    + `<p class="price">${price}</p>`
    + (age !== shownAge ? `<p class="age">Price checked ${age}</p>` : '')
    + `<p class="meta">${esc([o.room, ...meta].join(' · '))}</p>`
    + (o.facts.length ? `<ul>${o.facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '')
    + `<p class="why">${esc(o.why)}</p>`
    + (o.cancellation ? `<p class="cancel">${esc(o.cancellation)}</p>` : '')
    + `<div class="acts">${acts}</div>`
    + (!v.passed && v.book && !link ? `<p class="tell">Tell me “Book option ${o.n}” to book it.</p>` : '')
    + `</div></article>`
}

/** The map with its numbered pins over it, credited to OpenStreetMap as its licence asks. */
// The star goes in first and the pins from the last card back, so where they crowd together the place marked
// lies beneath and the first cards' numbers, the ones the priority put first, stay on top.
function mapFigure(g: Guide, m: GuideMap, picture: string, big: boolean): string {
  const pin = (p: GuideMap['pins'][number]) => `<a class="pin${p.n === g.pick ? ' pick' : ''}" href="#o${p.n}" style="left:${p.x}%;top:${p.y}%">${p.n}</a>`
  const spot = m.anchor && g.anchor ? `<span class="pin spot" style="left:${m.anchor.x}%;top:${m.anchor.y}%">★</span>` : ''
  return `<figure class="map${big ? ' big' : ''}"><div class="frame"><img src="${esc(picture)}" alt="Map of the stays in ${esc(g.place)}" width="720" height="480">${spot}${[...m.pins].reverse().map(pin).join('')}</div>`
    + `<figcaption><span>${spot ? `★ ${esc(g.anchor!.name)}` : ''}</span><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a></figcaption></figure>`
}

/**
 * The guide's page body. One renderer: the priority sets the order (fixed when the guide was made), the line
 * each card leads with, and where the map goes (first and large when location matters most, after the cards
 * otherwise). The prices show their age, since the page never reads them again.
 */
export function renderGuide(g: Guide, title: string, v: GuideView): string {
  const oldest = g.options.reduce((a, o) => Math.min(a, Date.parse(o.checkedAt)), Number.POSITIVE_INFINITY)
  const shownAge = ago(new Date(oldest), v.now)
  const days = Math.floor((v.now.getTime() - oldest) / DAY)
  const cheapest = g.options.reduce((a, o) => (o.total < a.total ? o : a), g.options[0]!).n
  const nights = nightsOf(g)
  const map = mapOf(g)
  const note = v.passed
    ? '<div class="note"><b>These dates have passed.</b> Ask me for a new guide.</div>'
    : days >= 1
      ? `<div class="note"><b>These prices are ${days === 1 ? 'a day' : `${days} days`} old.</b> I check the live price before I book and tell you if it changed.</div>`
      : ''
  return `<h1>${esc(title)}</h1><p class="lede">${esc(g.intro)}</p>`
    + `<p class="trip">${esc([g.place, stayDates(g), nightsWord(nights), g.guests].join(' · '))}</p>`
    + `<p class="checked">Prices checked ${shownAge}</p>${note}`
    + (map && v.map && g.priority === 'location' ? mapFigure(g, map, v.map, true) : '')
    + `<div class="stays">${g.options.map((o) => card(g, o, v, shownAge, cheapest, map && v.map ? map : undefined)).join('')}</div>`
    + (map && v.map && g.priority !== 'location' ? mapFigure(g, map, v.map, false) : '')
}

/** The start of a day where the owner lives: a guide closes to everyone else from the start of its check-in day. */
export function dayStart(day: string, timeZone: string): Date {
  const guess = new Date(`${day}T00:00:00Z`)
  const at = (tz: string) => new Date(guess.toLocaleString('en-US', { timeZone: tz }))
  let shown: Date
  try {
    shown = at(timeZone)
  } catch {
    shown = at('UTC')
  }
  return new Date(guess.getTime() - (shown.getTime() - at('UTC').getTime()))
}

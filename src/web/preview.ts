// The card under a link in Chat (issue #172, part 3), as WhatsApp draws one: the page's picture, title and
// site. It is made once, on the server, the first time the message is shown, and saved on the message; the
// phone never loads anything from the other site until the person taps, so opening the chat gives their
// address to no one. Impulse's own links need no fetch: their cards are known here.
//
// The address is someone else's choice, so the fetch is strict: http(s) on the usual ports only, every host
// looked up and refused if any of its addresses is private or local, the connection made to the very address
// that was checked (a name can answer differently a moment later), each redirect checked the same way (at
// most 3), and the page and picture held to a size and a time while they stream in.
import { lookup } from 'node:dns/promises'
import { isIP, type LookupFunction } from 'node:net'
import http, { type IncomingHttpHeaders } from 'node:http'
import https from 'node:https'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import type { Readable } from 'node:stream'
import { createHash, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { route, json, body } from '../server.ts'
import { AuthError } from './auth.ts'
import { orm } from '../db/pool.ts'
import { messages } from '../db/repo.ts'
import * as t from '../db/schema.ts'
import { getObject, putObject } from '../storage/r2.ts'
import { mediaUrl } from '../storage/media.ts'
import { appLink } from '../agent/outbox.ts'
import { filesBase, inviteBase, pageIdsIn } from './hosts.ts'
import { linkCard } from './cards.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { firstLink, open, ownMessage, type Preview } from './chat.ts'

/** Whether an address is one a fetch must never reach: private, local, link-local, shared or reserved. */
export function privateAddress(ip: string): boolean {
  let a = ip.toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a)
  if (mapped) a = mapped[1]!
  if (isIP(a) === 4) {
    const [p, q] = a.split('.').map(Number) as [number, number]
    return p === 0 || p === 10 || p === 127 || (p === 100 && q >= 64 && q <= 127) || (p === 169 && q === 254) || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 192 && q === 0) || (p === 198 && (q === 18 || q === 19)) || p >= 224
  }
  if (isIP(a) === 6) return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a) || /^64:ff9b:/.test(a) || /^2001:db8/.test(a) || /^::ffff:/.test(a) || /^::(\d|$)/.test(a)
  return true
}

/** What a host name resolves to, for the check. Replaced in tests. */
export type Resolver = (host: string) => Promise<string[]>
let resolve: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((r) => r.address)
export const setResolver = (r: Resolver) => void (resolve = r)

/** Throws unless the address is a public web address on a usual port. Answers it with the address to connect to. */
export async function checked(raw: string): Promise<{ url: URL; address: string }> {
  const u = new URL(raw)
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error('not a web address')
  if (u.port && !['80', '443', '8080', '8443'].includes(u.port)) throw new Error('unusual port')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [host] : await resolve(host)
  if (!addresses.length || addresses.some(privateAddress)) throw new Error('private address')
  return { url: u, address: addresses[0]! }
}
export const checkAddress = async (raw: string): Promise<URL> => (await checked(raw)).url

/** One answer from another site: its status, its headers, and its body as it comes (still packed, if it was). */
export interface Answer { status: number; headers: IncomingHttpHeaders; body: Readable }
/** What asks another site for an address, connecting to `address` whatever the name says by then. Replaced in tests. */
export type Transport = (url: URL, address: string, o: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Answer>

/**
 * Asks over a connection made to `address`, the one that was checked. A plain fetch looks the name up again when it
 * connects, and a name set up for it can answer with a public address for the check and a private one a moment
 * later (DNS rebinding), which would let a link reach machines inside our own network. The name is still what the
 * site's certificate is checked against.
 */
export const pinnedGet: Transport = (url, address, o) =>
  new Promise((done, fail) => {
    const family = isIP(address) === 6 ? 6 : 4
    const pinned: LookupFunction = (_host, options, cb) => {
      const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all
      if (all) (cb as unknown as (e: null, list: Array<{ address: string; family: number }>) => void)(null, [{ address, family }])
      else (cb as unknown as (e: null, a: string, f: number) => void)(null, address, family)
    }
    const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'GET', headers: o.headers, signal: o.signal, agent: false, lookup: pinned }, (res) => done({ status: res.statusCode ?? 0, headers: res.headers, body: res }))
    req.once('error', fail)
    req.end()
  })
let transport: Transport = pinnedGet
export const setTransport = (t: Transport) => void (transport = t)

/** The body unpacked, when the site packed it. */
function unpacked(a: Answer): Readable {
  const how = String(a.headers['content-encoding'] ?? '').trim().toLowerCase()
  const un = how === 'gzip' || how === 'x-gzip' ? createGunzip() : how === 'deflate' ? createInflate() : how === 'br' ? createBrotliDecompress() : undefined
  if (!un) return a.body
  a.body.once('error', (e) => un.destroy(e))
  return a.body.pipe(un)
}

/** Reads at most `limit` bytes of a body (as unpacked: a small packed file cannot grow past it), within the time left. */
async function readCapped(body: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of body) {
    size += (c as Buffer).length
    if (size > limit) {
      body.destroy()
      throw new Error('too large')
    }
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks)
}

/** Fetches an address someone else chose, following at most 3 redirects, each one checked. */
export async function safeFetch(url: string, o: { limit: number; accept: string; ms?: number }): Promise<{ data: Buffer; type: string; url: string }> {
  const deadline = AbortSignal.timeout(o.ms ?? 5000)
  let at = url
  for (let hop = 0; hop <= 3; hop++) {
    const to = await checked(at)
    const r = await transport(to.url, to.address, { signal: deadline, headers: { accept: o.accept, 'accept-encoding': 'gzip, deflate, br', 'user-agent': 'Mozilla/5.0 (compatible; ImpulseLinkPreview/1.0; +https://impulse.you)' } })
    if (r.status >= 300 && r.status < 400) {
      const next = r.headers.location
      r.body.destroy()
      if (!next) throw new Error('redirect without a place')
      at = new URL(next, to.url).toString()
      continue
    }
    if (r.status < 200 || r.status >= 300) {
      r.body.destroy()
      throw new Error(`status ${r.status}`)
    }
    if (Number(r.headers['content-length'] ?? 0) > o.limit) {
      r.body.destroy()
      throw new Error('too large')
    }
    return { data: await readCapped(unpacked(r), o.limit), type: String(r.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase(), url: at }
  }
  throw new Error('too many redirects')
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/\s+/g, ' ').trim()

/** The longest a tag in a page's head is read to: a real one is a few hundred characters. */
const TAG = 4096

/**
 * A page with its scripts cut out, in one pass. Never a pattern here: on a megabyte of "<script>" with no end, one
 * that looks for the nearest end starts again at every tag, and the whole server waits for half a minute (review of
 * PR #243). A script that never ends takes the rest of the page with it.
 */
export function withoutScripts(html: string): string {
  const low = html.toLowerCase()
  let out = ''
  let at = 0
  for (;;) {
    const open = low.indexOf('<script', at)
    if (open < 0) return out + html.slice(at)
    out += html.slice(at, open)
    const close = low.indexOf('</script', open)
    if (close < 0) return out
    const end = low.indexOf('>', close)
    if (end < 0) return out
    at = end + 1
  }
}

/** Every `<name ...>` tag of a page, in one pass: a tag with no end, or longer than a real one, is passed over. */
export function tagsOf(html: string, name: string): string[] {
  const low = html.toLowerCase()
  const start = `<${name}`
  const out: string[] = []
  let at = 0
  for (;;) {
    const open = low.indexOf(start, at)
    if (open < 0) return out
    at = open + start.length
    // "<meta" and "<link", not "<metadata".
    if (/[a-z0-9-]/.test(low[at] ?? '')) continue
    const end = low.indexOf('>', at)
    if (end < 0) return out
    if (end - open <= TAG) out.push(html.slice(open, end + 1))
    at = end + 1
  }
}

/** The card's words and picture from a page's tags (Open Graph, falling back to the title). */
export function readTags(html: string, base: string): { title?: string; site?: string; image?: string; description?: string; icon?: string } {
  // The page's head, wherever it ends: some put their tags far in (Google Meet's sit past 300 KB, after its
  // scripts), so a fixed slice missed them and the link went without a card (issue #242). The fetch is already
  // capped at 1 MB.
  // Scripts go first: one may hold the text "</head>" well before the tags.
  const page = withoutScripts(html)
  const end = page.search(/<\/head>/i)
  const head = end > 0 ? page.slice(0, end) : page
  // Each kind of tag is gathered once; the first of a name is the one that counts.
  const metas = new Map<string, string>()
  for (const tag of tagsOf(head, 'meta')) {
    const key = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase()
    if (key && !metas.has(key)) metas.set(key, decode(/content\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? ''))
  }
  const meta = (name: string) => metas.get(name) || undefined
  const plainTitle = () => {
    const open = tagsOf(head, 'title')[0]
    const from = open ? head.indexOf(open) + open.length : -1
    const to = from < 0 ? -1 : head.toLowerCase().indexOf('</title', from)
    return to < 0 ? '' : decode(head.slice(from, Math.min(to, from + TAG)))
  }
  const title = meta('og:title') ?? meta('twitter:title') ?? plainTitle()
  const image = meta('og:image') ?? meta('og:image:url') ?? meta('twitter:image')
  let abs: string | undefined
  try {
    abs = image ? new URL(image, base).toString() : undefined
  } catch {
    abs = undefined
  }
  // The site's icon: its own <link rel="icon">, else the usual /favicon.ico.
  let icon: string | undefined
  for (const tag of tagsOf(head, 'link')) {
    const rel = /rel\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase() ?? ''
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
    if (href && /(^|\s)(shortcut\s+)?icon(\s|$)/.test(rel)) {
      icon = decode(href)
      break
    }
  }
  try {
    icon = new URL(icon ?? '/favicon.ico', base).toString()
  } catch {
    icon = undefined
  }
  return { ...(icon ? { icon } : {}), ...(title ? { title: title.slice(0, 200) } : {}), ...(meta('og:site_name') ? { site: meta('og:site_name')!.slice(0, 80) } : {}), ...(abs ? { image: abs } : {}), ...((meta('og:description') ?? meta('description')) ? { description: (meta('og:description') ?? meta('description'))!.slice(0, 300) } : {}) }
}

/**
 * The card for one of Impulse's own links, when it is one: a page it made, an invite, a trusted-people link. A page
 * that is not public has a card only for its owner: anyone else gets null (an own link with no card), so its title
 * never reaches someone it was not made for. undefined means the link is not one of Impulse's own.
 */
export async function ownCard(link: string, viewer: string): Promise<Preview | null | undefined> {
  let u: URL
  try {
    u = new URL(link)
  } catch {
    return undefined
  }
  const host = (b: string | undefined) => !!b && new URL(b).host === u.host
  const app = new URL(appLink('/')).host === u.host
  // A page Impulse made: its title, its one-line summary and its picture.
  const ids = host(filesBase()) ? pageIdsIn(u.pathname) : app ? [/^\/p\/([^/]+)\/?$/.exec(u.pathname)?.[1]].filter((x): x is string => !!x) : []
  for (const id of ids) {
    const [p] = await orm().select({ userId: t.pages.userId, isPublic: t.pages.isPublic, title: t.pages.title, summary: t.pages.summary, imageKey: t.pages.imageKey }).from(t.pages).where(eq(t.pages.id, id))
    if (p && !p.isPublic && p.userId !== viewer) return null
    if (p) return { url: link, title: p.title, site: 'Impulse', ...(p.summary ? { description: p.summary } : {}), ...(p.imageKey ? { image: `r2:${p.imageKey}` } : {}) }
  }
  // A task of theirs (agent/taskview.ts): its title and where it stands, for its owner alone, as a page's card is.
  const task = app ? /^\/t\/([\w-]{8,64})\/?$/.exec(u.pathname)?.[1] : undefined
  if (task) {
    const [r] = await orm().select({ userId: t.tasks.userId, title: t.tasks.title, status: t.tasks.status, why: t.tasks.why }).from(t.tasks).where(eq(t.tasks.id, task))
    if (!r || r.userId !== viewer) return null
    const { TASK_LABEL } = await import('../../shared/task.ts')
    return { url: link, title: r.title, site: 'Impulse', description: [TASK_LABEL[r.status as keyof typeof TASK_LABEL] ?? '', r.why ?? ''].filter(Boolean).join('. ').slice(0, 300) }
  }
  // An invite or trusted-people link: the card made for other apps.
  const path = host(inviteBase()) && /^\/j\//.test(u.pathname) ? u.pathname.replace(/^\/j\//, '/c/') : app ? u.pathname : undefined
  if (path && /^\/(invite|c)\//.test(path)) {
    const c = await linkCard(path)
    if (c) return { url: link, title: c.title, site: 'Impulse', description: c.text, image: appLink(c.image) }
  }
  return undefined
}

/** Makes the card for a link: Impulse's own, or read from the page, with its picture copied into storage. */
export async function makePreview(link: string, userId: string): Promise<Preview | undefined> {
  const own = await ownCard(link, userId)
  if (own !== undefined) return own ?? undefined
  // A secure form link is never fetched or shown as a card.
  if (/\/s\/[^/]+/.test(new URL(link).pathname) && new URL(appLink('/')).host === new URL(link).host) return undefined
  const page = await safeFetch(link, { limit: 1024 * 1024, accept: 'text/html,application/xhtml+xml' })
  if (!/html/.test(page.type)) return undefined
  const tags = readTags(page.data.toString('utf8'), page.url)
  if (!tags.title) return undefined
  // The picture and the site's icon are fetched together, not one after the other (review of PR #243: each may take
  // up to 5 s on a slow site, and the card shown while typing waits for both).
  const picture = async (): Promise<string | undefined> => {
    if (!tags.image) return undefined
    try {
      const pic = await safeFetch(tags.image, { limit: 3 * 1024 * 1024, accept: 'image/*' })
      if (/^image\/(jpeg|png|webp|gif)$/.test(pic.type) && pic.data.length) {
        const key = `previews/${userId}/${randomUUID()}.${pic.type.split('/')[1]!.replace('jpeg', 'jpg')}`
        await putObject(key, pic.data, pic.type)
        return `r2:${key}`
      }
    } catch {
      /* the card goes without its picture */
    }
    return undefined
  }
  // The site's icon is fetched here once and kept with the picture, so a reader's phone never asks the site for it
  // (which would tell the site who read the message, and when). Kept once per site for each person, named by its
  // address, so every card from the same site shares one copy.
  const siteIcon = async (): Promise<string | undefined> => {
    if (!tags.icon) return undefined
    try {
      const pic = await safeFetch(tags.icon, { limit: 256 * 1024, accept: 'image/*' })
      const kind = /^image\/(png|x-icon|vnd\.microsoft\.icon|svg\+xml|webp|jpeg|gif)$/.exec(pic.type)?.[1]
      if (kind && pic.data.length) {
        const ext = { png: 'png', 'x-icon': 'ico', 'vnd.microsoft.icon': 'ico', 'svg+xml': 'svg', webp: 'webp', jpeg: 'jpg', gif: 'gif' }[kind]
        const key = `previews/${userId}/icon-${createHash('sha256').update(tags.icon).digest('hex').slice(0, 32)}.${ext}`
        await putObject(key, pic.data, pic.type)
        return `r2:${key}`
      }
    } catch {
      /* the card goes without the icon */
    }
    return undefined
  }
  const [image, icon] = await Promise.all([picture(), siteIcon()])
  return { url: link, title: tags.title, site: tags.site ?? new URL(page.url).hostname.replace(/^www\./, ''), ...(image ? { image } : {}), ...(icon ? { icon } : {}), ...(tags.description ? { description: tags.description } : {}) }
}

/**
 * The card for an address, kept a day by address, so the card shown while typing and the card under the sent
 * message are made by one fetch. "none" is kept too: a page with no card is not fetched again within the day.
 */
export async function cardFor(link: string, userId: string): Promise<Preview | undefined> {
  // Impulse's own links are answered for this person, never from the copy kept for everyone: a private page's card
  // is its owner's alone.
  const own = await ownCard(link, userId).catch(() => null)
  if (own !== undefined) return own ?? undefined
  // v2: cards remembered as "none" before the head fix are not trusted (issue #242); v3: cards now carry the site's
  // icon, kept in our storage.
  const key = `cards/v3/${createHash('sha256').update(link).digest('hex').slice(0, 40)}.json`
  const kept = await getObject(key).catch(() => undefined)
  if (kept && Date.now() - Number(kept.meta.fetched ?? 0) < 86_400_000) {
    const v = JSON.parse(Buffer.from(kept.data).toString('utf8')) as Preview | 'none'
    return v === 'none' ? undefined : v
  }
  const p = await makePreview(link, userId).catch(() => undefined)
  await putObject(key, JSON.stringify(p ?? 'none'), 'application/json', { fetched: String(Date.now()) }).catch(() => {})
  return p
}

/** A saved card as the screen loads it: a picture in our storage becomes a signed link. */
export const shownPreview = (p: Preview): Preview => ({ ...p, ...(p.image?.startsWith('r2:') ? { image: mediaUrl(p.image.slice(3)) } : {}), ...(p.icon?.startsWith('r2:') ? { icon: mediaUrl(p.icon.slice(3)) } : { icon: undefined }) })

/**
 * The card for a link being typed, as WhatsApp shows one above the field before sending. The address is one
 * the person typed; the page is fetched by our server under the same strict rules as every card (never a
 * private or local address, every redirect checked, size and time limits), never by the phone. Signed-in
 * people only, within the same daily allowance as cards under messages.
 */
route('POST', '/api/chat/card', async (_req, res, ctx) => {
  const u = open(ctx)
  const b = body<{ url?: unknown }>(ctx)
  const link = typeof b.url === 'string' ? firstLink(b.url.slice(0, 2000)) : undefined
  if (!link) throw new AuthError('Bad request.')
  if (!(await allow(`preview:${u.id}`, ceilings.linkCardsPerPersonPerDay(), windows.DAY))) return json(res, 200, { preview: null })
  const p = await cardFor(link, u.id)
  json(res, 200, { preview: p ? shownPreview(p) : null })
})

/**
 * The screen asks for the card of a message it shows with a link. The message is named, never an address,
 * and must be one the chat shows the person (ownMessage in web/chat.ts: their own conversation, or an app group
 * they are in). Fetching a page is for an open account only, as while typing. The card, or "none", is saved on
 * the message, so it is made once.
 */
route('POST', '/api/chat/preview', async (_req, res, ctx) => {
  const u = open(ctx)
  const b = body<{ id?: unknown }>(ctx)
  const m = await ownMessage(u.id, b.id)
  if (!m) throw new AuthError('Not found.', 404)
  const meta = (m.meta ?? {}) as Record<string, unknown>
  const link = firstLink(m.body ?? '')
  // A card for Impulse's own link is made for each reader and never saved on the message, which a group shares.
  const own = link ? await ownCard(link, u.id).catch(() => null) : undefined
  if (own !== undefined) return json(res, 200, { preview: own ? shownPreview(own) : null })
  if (meta.preview) return json(res, 200, { preview: meta.preview === 'none' ? null : shownPreview(meta.preview as Preview) })
  if (!link) return json(res, 200, { preview: null })
  if (!(await allow(`preview:${u.id}`, ceilings.linkCardsPerPersonPerDay(), windows.DAY))) return json(res, 200, { preview: null })
  const p = await cardFor(link, u.id)
  await messages.mergeMeta(m.id, { preview: p ?? 'none' })
  json(res, 200, { preview: p ? shownPreview(p) : null })
})

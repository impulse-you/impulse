// What the Android app needs of the web (issue #348): the human check on its sign-in screen, and a way to open the
// few pages that still live here (a vault form, a private file, connecting an account) without signing in twice.
//
// The app's session is a bearer token in the phone's keystore; a page needs a cookie. A page is given one in two
// ways, and both make the same kind of session: an hour long, never renewed, and deleted with the app's own
// (auth.ts startPageSession).
//
//  - In the app's own web view, the app sends its bearer token on the first request (GET /api/session/web). A
//    page in someone's browser cannot be made to send that header, so nothing else is asked.
//  - In the phone's own browser, which Google's sign-in insists on, no header can be sent. The app asks for a
//    link that works once and for a minute (POST /api/session/link). Opening it signs no one in: it shows whose
//    account it is and asks. Without that question, anyone could make such a link for their own account and lead
//    another person's browser to it, and that person would then connect their Google account, or save a card,
//    into a stranger's Impulse. A browser already signed in as the same person is not asked and keeps its sign-in.
import { LIGHT } from '../../shared/tokens.ts'
import type { ServerResponse } from 'node:http'
import { body, json, route, sessionCookie } from '../server.ts'
import { APP_PAGE_TTL_S, AuthError, signInFrom, startPageSession } from './auth.ts'
import { hashToken } from './tokens.ts'
import { createLink, findLink, useLink, type LinkRow } from '../agent/links.ts'
import { appLink } from '../agent/outbox.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { users } from '../db/repo.ts'
import { config } from '../config.ts'
import { catalog } from '../connect/catalog.ts'
import { filesBase } from './hosts.ts'

/**
 * A path on this site to open signed in, or nothing. The app names the page it wants, so what it names is held to
 * this site: it must start with one "/" (never "//" or "/\\", which a browser reads as another site), and it must
 * still be this site once a browser has read it. A browser drops tabs and line breaks from an address, so
 * "/\t/evil.example" would become "//evil.example".
 */
export function samePath(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 1024 || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return undefined
  const site = 'http://impulse.invalid'
  try {
    const u = new URL(v, site)
    return u.origin === site ? u.pathname + u.search : undefined
  } catch {
    return undefined
  }
}

/** How long a link for the phone's browser can be opened. The app opens it the moment it is made. */
const LINK_TTL_MS = 60_000

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** A small page in Impulse's own look, for the two things said outside the workspace here. */
function page(title: string, text: string, extra = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100dvh;display:flex;flex-direction:column;align-items:center;padding:12vh 1.25rem 2.5rem;box-sizing:border-box;background:${LIGHT.paper};color:${LIGHT.ink};font:16px/1.5 ui-sans-serif,system-ui,sans-serif;text-align:center}img{height:2.5rem;margin-bottom:3rem}h1{font:400 2rem/1.2 ui-serif,Georgia,serif;margin:.75rem 0 0}p{margin:.75rem 0 0;color:${LIGHT.inkSoft};max-width:24rem}button{height:2.75rem;padding:0 1.75rem;margin-top:2rem;border:0;border-radius:999px;background:${LIGHT.ink};color:${LIGHT.paper};font:500 .9rem ui-sans-serif,system-ui,sans-serif}</style></head>
<body><img src="${appLink('/brand/impulse-logotype-ink.svg')}" alt="Impulse"><h1>${esc(title)}</h1><p>${esc(text)}</p>${extra}</body></html>`
}
function html(res: ServerResponse, status: number, doc: string) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(doc)
}
const gone = (res: ServerResponse) => html(res, 410, page('This link has expired.', 'Open it again from the Impulse app.'))

/** One more page opened signed in by this person's app, counted by the hour. */
async function counted(userId: string) {
  if (!(await allow(`weblink:${userId}`, ceilings.webLinksPerHour(), windows.HOUR))) throw new AuthError('Too many pages opened. Please try again later.', 429)
}

/** Only the app itself, by its own session: not a browser's cookie, and not a page the app opened. */
function theApp(ctx: { user?: { id: string } | undefined; token?: string | undefined; bearer?: boolean; page?: boolean }) {
  if (!ctx.user || !ctx.token || !ctx.bearer) throw new AuthError('Please sign in.', 401)
  if (ctx.page) throw new AuthError('Forbidden.', 403)
  return { userId: ctx.user.id, session: hashToken(ctx.token) }
}

// ---- The human check, for the app's sign-in screen ---------------------------------------------------------

/**
 * A page that shows only the human check and hands its answer to the app that holds it in a web view. The check
 * must run on a page of this site, which is the one it is registered for, so the app cannot draw it itself. With
 * no check set up (a developer's machine) the page says so at once and the app goes on without an answer, which
 * the server then does not ask for either (auth.ts verifyTurnstile).
 */
route('GET', '/app/check', async (_req, res) => {
  const key = config.turnstile.siteKey
  const tell = `function tell(m){var w=window.ReactNativeWebView;if(w)w.postMessage(JSON.stringify(m))}`
  const doc = key
    ? `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Impulse</title>
<style>html,body{margin:0;background:transparent}body{display:flex;justify-content:center}</style></head><body><div id="check"></div>
<script>${tell}
function ready(){turnstile.render('#check',{sitekey:${JSON.stringify(key)},appearance:'interaction-only',callback:function(t){tell({token:t})},'expired-callback':function(){tell({expired:true})},'timeout-callback':function(){tell({expired:true})},'before-interactive-callback':function(){tell({asking:true})},'error-callback':function(c){tell({error:String(c||'')})}})}</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=ready" async defer onerror="tell({error:'unreachable'})"></script></body></html>`
    : `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Impulse</title></head><body><script>${tell};tell({token:''})</script></body></html>`
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(doc)
})

// ---- Coming back from connecting an account ------------------------------------------------------------------

/**
 * Where connecting an account ends when it was started from the app (the app asks to come back here). The
 * connecting itself happened in the phone's browser, so this page only says how it went and that the tab can be
 * closed. The app looks again at what is connected when the tab closes. The service is named from the catalog:
 * nothing written in the address is put on the page.
 */
route('GET', '/app/done', async (_req, res, ctx) => {
  const id = ctx.url.searchParams.get('connected')
  const failed = ctx.url.searchParams.has('error')
  const name = id ? catalog().find((c) => c.id === id)?.name : undefined
  const back = 'You can close this page and go back to Impulse.'
  if (failed) return html(res, 200, page('That did not connect.', 'Nothing was changed. Close this page and go back to Impulse to try again.'))
  html(res, 200, page(id ? `${name ?? 'Your account'} is connected.` : 'All done.', back))
})

// ---- A page opened from the app, signed in ------------------------------------------------------------------

/** In the app's own web view: the bearer token on this first request is the proof, and the page gets its hour. */
/**
 * Where the app's own web view may be sent, signed in: a path on this site, or a page on Impulse's own files
 * address, where the links to files Impulse made are (web/hosts.ts). That address is matched whole, as the server
 * has it set, never by how an address begins or ends. It holds no sign-in of its own: a private file is handed back
 * from there to this site, where the web view by then has its hour.
 */
function ownPlace(v: unknown): string | undefined {
  const path = samePath(v)
  if (path) return path
  const files = filesBase()
  if (!files || typeof v !== 'string' || v.length > 1024) return undefined
  try {
    const u = new URL(v)
    return u.origin === new URL(files).origin && !u.username && !u.password ? u.origin + u.pathname + u.search : undefined
  } catch {
    return undefined
  }
}

route('GET', '/api/session/web', async (req, res, ctx) => {
  const app = theApp(ctx)
  const to = ownPlace(ctx.url.searchParams.get('to'))
  if (!to) throw new AuthError('Bad request.')
  await counted(app.userId)
  const token = await startPageSession(ctx.user!, app.session, signInFrom(req.headers, req.socket.remoteAddress))
  if (!token) throw new AuthError('Please sign in.', 401)
  res.writeHead(302, { location: to, 'set-cookie': sessionCookie(token, APP_PAGE_TTL_S), 'cache-control': 'no-store' })
  res.end()
})

/** For the phone's own browser: a link that works once, for a minute. */
route('POST', '/api/session/link', async (_req, res, ctx) => {
  const app = theApp(ctx)
  const to = samePath(body<{ to?: unknown }>(ctx).to)
  if (!to) throw new AuthError('Bad request.')
  await counted(app.userId)
  const { token } = await createLink(app.userId, 'open', { to, session: app.session }, { ttlMs: LINK_TTL_MS })
  json(res, 200, { url: appLink(`/api/session/open?t=${token}`) })
})

async function openable(token: string): Promise<LinkRow | undefined> {
  const l = token ? await findLink(token) : undefined
  return l && l.purpose === 'open' && !l.usedAt && l.expiresAt > new Date() ? l : undefined
}

/** Opening the link: straight on for a browser that is already this person's, and a question for any other. */
route('GET', '/api/session/open', async (_req, res, ctx) => {
  const t = ctx.url.searchParams.get('t') ?? ''
  const l = await openable(t)
  if (!l) return gone(res)
  const to = samePath(l.meta.to) ?? '/'
  if (ctx.user?.id === l.userId && !ctx.bearer) {
    if (!(await useLink(t))) return gone(res)
    res.writeHead(302, { location: to, 'cache-control': 'no-store' })
    return void res.end()
  }
  const owner = await users.byId(l.userId)
  if (!owner || owner.status === 'deleted') return gone(res)
  const first = owner.name?.trim().split(/\s+/)[0]
  const tail = owner.phone.replace(/\D/g, '').slice(-4)
  html(res, 200, page(
    first ? `Continue as ${first}?` : 'Continue to Impulse?',
    `This signs this browser in to the Impulse account ending in ${tail} for one hour. If that is not your account, close this page.`,
    `<form method="post" action="/api/session/open"><input type="hidden" name="t" value="${esc(t)}"><button type="submit">Continue</button></form>`,
  ))
})

/** They said yes: the link is used up, and this browser is signed in for the hour. */
route('POST', '/api/session/open', async (req, res, ctx) => {
  const t = new URLSearchParams(ctx.raw).get('t') ?? ''
  const l = await openable(t)
  if (!l || !(await useLink(t))) return gone(res)
  const owner = await users.byId(l.userId)
  const token = owner && owner.status !== 'deleted' ? await startPageSession(owner, String(l.meta.session ?? ''), signInFrom(req.headers, req.socket.remoteAddress)) : undefined
  if (!token) return gone(res)
  res.writeHead(303, { location: samePath(l.meta.to) ?? '/', 'set-cookie': sessionCookie(token, APP_PAGE_TTL_S), 'cache-control': 'no-store' })
  res.end()
})

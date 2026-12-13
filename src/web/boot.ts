// What a signed-in page needs to draw itself, put into the page when it is sent.
//
// The workspace is a single-page app: the browser used to fetch the page, then the script, then ask who is
// signed in, then (for Settings) ask three more things, each a trip to the server and back. From a phone on
// another continent that is several seconds, and any hiccup on a mobile network stalls one of the steps.
// The server already knows the answers when it sends the page, so it sends them with it. The app starts with
// its data and asks for nothing before it draws.
import type { User } from '../db/repo.ts'
import { identities } from '../db/repo.ts'
import { numbers, numbersFor, textedMessagesLine } from '../gateway/numbers.ts'
import { usage } from '../agent/usage.ts'
import { isAdmin } from './admin.ts'
import { connectorList, inviteFor } from './api.ts'
import { passkeyState } from './passkeys.ts'
import { chatList } from './chat.ts'
import { publicUser } from '../server.ts'

/** What `GET /api/me` answers. */
export async function meData(u: User) {
  const [ids, n] = await Promise.all([identities.forUser(u.id), numbers().catch(() => ({}))])
  const texted = await textedMessagesLine(u.id, ids)
  // The app's own chat is not an address to show anyone: its id there is the account's own.
  return { user: publicUser(u), channels: ids.filter((i) => i.channel !== 'app').map((i) => ({ channel: i.channel, address: i.externalId })), numbers: numbersFor(n, texted), ...(isAdmin(u.phone) ? { admin: true } : {}) }
}

/**
 * The pages of the signed-in workspace. Settings' own pages (/settings/general and the rest) are any one word
 * under it, so a new one needs nothing here: the app shows its own not-found page for a name it does not have.
 */
export const WORKSPACE = /^\/(chat(\/[^/]+|\/join\/[^/]+)?|chats|settings(\/[a-z]+(-[a-z]+)*)?|vault|tasks|t\/[\w-]{8,64}|connections|admin|design)\/?$/
/** Settings and its own pages, which all carry what Settings shows: its rows say what each page holds. */
export const SETTINGS = /^\/settings(\/[a-z]+(-[a-z]+)*)?\/?$/
/**
 * The step that offered Google after the profile, removed on 2026-12-12 (Google is connected from Settings). Its
 * address is still answered, as a page loaded before then sends a just-saved profile to it, and a connection started
 * from it comes back to it.
 */
const RETIRED_STEP = /^\/connect-google\/?$/
/** Every address the app itself answers (the rest are not found). */
/** Who may open a page Impulse made: its owner's own choice, so it needs them signed in. */
export const PAGE_SHARE = /^\/p\/[^/]+\/share\/?$/
const PAGES = [/^\/$/, /^\/(signin|start|profile|shortcut|get-started)\/?$/, RETIRED_STEP, /^\/connect\/whatsapp\/?$/, /^\/link-icloud\/?$/, /^\/(s|c)\/[^/]+\/?$/, /^\/invite\/[^/]+\/?$/, PAGE_SHARE, WORKSPACE]
export const isPage = (pathname: string) => PAGES.some((p) => p.test(pathname))

const complete = (u: User) => !!u.name && !!u.email
const SITE = 'http://impulse.invalid'
/**
 * A same-site path asked for in ?next=, as a browser reads it, else the start of the app. It must start with one "/"
 * (never "//" or "/\\", which a browser reads as another site), and it must still be this site once a browser has
 * read it: a browser drops tabs and line breaks from an address, so "/\t/evil.example" would become
 * "//evil.example". The pages apply the same rule (web/src/lib/same-site.ts).
 */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/'
  try {
    const u = new URL(next, SITE)
    return u.origin === SITE ? u.pathname + u.search + u.hash : '/'
  } catch {
    return '/'
  }
}

/** After sign-in: a chat address becomes the start of the app (web/src/lib/install.ts afterSignIn). */
const landing = (next: string | null | undefined) => { const n = safeNext(next); return /^\/chats?(\/(?!join\/)|$|\?)/.test(n) ? '/' : n }

/**
 * Where a page request should be sent instead, if anywhere. The app made these moves itself, after loading:
 * a signed-in person opening the sign-in page loaded the app twice. The server knows who is asking, so it
 * answers with the right address at once.
 */
export function pageRedirect(url: URL, user: User | undefined): string | undefined {
  const path = url.pathname
  // The profile step keeps where they were going (a connect or invite link), so they get there afterwards.
  const profile = (next: string | null | undefined) => {
    const to = safeNext(next)
    return to !== '/settings' && to !== '/' ? `/profile?next=${encodeURIComponent(to)}` : '/profile'
  }
  // The start of the app is served, not redirected: the page knows whether it was opened from its own icon
  // (then Chat) or in a browser (then Settings), which the server cannot tell. Whatever start address a phone
  // remembers for an app installed earlier, it lands here.
  if (path === '/') return user ? (complete(user) ? undefined : '/profile') : '/signin'
  // The What Impulse knows page is gone (as Instinct has none). Its address may sit in a message already sent, so it
  // lands on Data and privacy, where Delete imported data now is.
  if (/^\/settings\/memory\/?$/.test(path)) return '/settings/account-management'
  // So is Reminders and routines: reminders are listed and cancelled by asking Impulse. Its address lands on Settings.
  if (/^\/settings\/reminders\/?$/.test(path)) return '/settings'
  // The old "Let's get started" step: new people now land on Settings, which has the same choice and more.
  if (/^\/get-started\/?$/.test(path)) return user ? '/settings' : '/signin'
  // The old step after the profile goes where it went on to: the link they were following, else Say hi in Settings,
  // never the in-app chat (web/src/lib/first-run.ts afterProfile applies the same rule).
  if (RETIRED_STEP.test(path)) {
    const to = landing(url.searchParams.get('next'))
    const on = /^\/(\?|#|$)/.test(to) ? '/settings' : to
    return user ? (complete(user) ? on : profile(on)) : `/signin?next=${encodeURIComponent(on)}`
  }
  // A chat address goes to the start instead, which knows whether it is the installed app (then Chat) or a browser
  // (then Settings); a group's invite link is kept.
  if (path === '/signin' || path === '/start') return user ? (complete(user) ? landing(url.searchParams.get('next')) : profile(url.searchParams.get('next'))) : undefined
  if (PAGE_SHARE.test(path)) return user ? undefined : `/signin?next=${encodeURIComponent(path)}`
  if (WORKSPACE.test(path)) return user ? (complete(user) ? undefined : profile(path + url.search)) : `/signin?next=${encodeURIComponent(path + url.search)}`
  return undefined
}

/** The pages that start with the Chats list: the app's start, the list, and a chat (the list is put beneath it). */
const CHATTY = /^\/(chats?|chat\/(?!join\/)[^/]+)?\/?$/

/** The data for a signed-in page, keyed as the app's queries are. Settings gets everything it shows. */
export async function bootFor(u: User, token: string | undefined, pathname: string): Promise<Record<string, unknown>> {
  // The start of the app is Settings in a browser, so it carries what Settings shows.
  const workspace = WORKSPACE.test(pathname) || pathname === '/'
  const settings = SETTINGS.test(pathname) || pathname === '/'
  // The app on a phone opens on Chat with the list drawn first, and an iPhone's swipe back shows a picture of the list
  // as it was then. Drawn from last time's copy while the server's answer was still on the way, that picture was out
  // of date, and the list changed under the person's finger as the swipe ended (the owner, 2026-12-05).
  const chatty = CHATTY.test(pathname)
  const [me, invites, passkeys, used, connectors, chats] = await Promise.all([
    meData(u),
    workspace ? inviteFor(u.id) : undefined,
    settings ? passkeyState(u.id, token) : undefined,
    settings ? usage(u) : undefined,
    settings ? connectorList(u.id) : undefined,
    chatty ? chatList(u).catch(() => undefined) : undefined,
  ])
  return { me, ...(chats ? { chats } : {}), ...(invites ? { invites } : {}), ...(passkeys ? { passkeys } : {}), ...(used ? { usage: used } : {}), ...(connectors ? { connectors } : {}) }
}

/** Characters that could end the block or start a tag, and the two line separators JSON allows but older script parsers do not. */
const UNSAFE = new RegExp(`[<>&${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`, 'g')

/**
 * Puts the data in the page as a JSON block, which a browser reads but never runs. `<`, `>` and `&` are
 * written as escapes so nothing in a name or an address can end the block or start a tag.
 */
export function embed(html: string, boot: Record<string, unknown>): string {
  const json = JSON.stringify(boot).replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  // When it was made: a page kept on the phone (web/public/sw.js) is read as that old, so the app asks again at once.
  return html.replace('<div id="root"></div>', `<script id="boot" type="application/json" data-at="${Date.now()}">${json}</script><div id="root"></div>`)
}

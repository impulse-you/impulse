// Which of Impulse's own addresses is which: the rules behind opening a link (lib/open.ts), kept apart from the
// phone so they can be tested without one.
import { API } from './env'

/** The path of an address on Impulse's own app host, or nothing for any other address. */
export function ownPath(url: string): string | undefined {
  try {
    const u = new URL(url)
    return u.origin === new URL(API).origin ? u.pathname + u.search : undefined
  } catch {
    return undefined
  }
}

/**
 * A link to a page Impulse made, when it is on Impulse's own files address (the server says which that is): the same
 * page's place on the app's own address, to open inside the app. The files address never knows who is looking, so
 * there even the page's owner was offered "Sign in"; on the app's address the app's web view is signed in, and the
 * owner gets Share. A files link is one segment, the page's id, after which a dash may start its name
 * (src/web/hosts.ts pageIdsIn). That address is matched whole, never by how a link begins or ends.
 */
export function filePlace(url: string, files: string | undefined | null): string | undefined {
  if (!files) return undefined
  try {
    const u = new URL(url)
    if (u.origin !== new URL(files).origin || u.username || u.password) return undefined
    const seg = /^\/([^/]+)\/?$/.exec(u.pathname)?.[1]
    if (!seg) return undefined
    return `/p/${seg.length > 8 && seg[8] === '-' ? seg.slice(0, 8) : seg}`
  } catch {
    return undefined
  }
}

/** Where one of Impulse's own paths opens inside the app: a screen of the app, or the signed-in web view. */
/** The web's pages that have a screen of their own in the app, and that screen. */
const SCREENS: Record<string, '/settings' | '/privacy' | '/export' | '/account' | '/people' | '/connectors' | '/tasks'> = {
  '/settings': '/settings',
  '/tasks': '/tasks',
  '/settings/privacy': '/privacy',
  '/settings/export': '/export',
  '/settings/account-management': '/account',
  '/connections': '/people',
}

export type Route =
  | { screen: 'chat' }
  | { screen: 'group'; id: string }
  | { screen: 'topic'; id: string }
  | { screen: 'task'; id: string }
  | { screen: 'app'; to: (typeof SCREENS)[string] }
  | { screen: 'connect'; to: string }
  | { screen: 'web'; to: string }
  | { screen: 'browser' }

export function routeFor(path: string): Route {
  const p = path.split('?')[0]!.replace(/\/$/, '') || '/'
  if (p === '/' || p === '/chat' || p === '/chats') return { screen: 'chat' }
  const t = /^\/chat\/topic\/([^/]+)$/.exec(p)
  if (t) return { screen: 'topic', id: decodeURIComponent(t[1]!) }
  const g = /^\/chat\/([^/]+)$/.exec(p)
  if (g && g[1] !== 'join') return { screen: 'group', id: decodeURIComponent(g[1]!) }
  // A task Impulse named in the chat: its own screen (app/task/[id].tsx).
  const task = /^\/t\/([\w-]{8,64})$/.exec(p)
  if (task) return { screen: 'task', id: task[1]! }
  // Connecting an account ends at the service's own sign-in, which refuses to run inside an app: it goes to the
  // phone's browser, through a link that works once (lib/connect.ts).
  if (p.startsWith('/api/connect/')) return { screen: 'connect', to: path }
  if (SCREENS[p]) return { screen: 'app', to: SCREENS[p] }
  // Media is signed and needs no sign-in: a browser sheet over the app shows it (lib/open.ts).
  if (p.startsWith('/m/')) return { screen: 'browser' }
  return { screen: 'web', to: path }
}

/**
 * Where an Impulse link that Android handed to the app opens: a group's chat, the screen that joins a group, a
 * connection request or a page Impulse made (pages of the web, opened signed in), or the chat for anything else. An invite's
 * code is given back too, to be sent when the person signs up. Only links to Impulse's own app host are read:
 * anything else opens the chat and nothing more.
 */
export function appPath(url: string): { to: string; invite?: string } {
  const path = ownPath(url)
  if (path === undefined) return { to: '/' }
  const p = path.split('?')[0]!.replace(/\/$/, '')
  // Each part is passed on as it was written, still encoded: it names one thing and cannot become a path.
  const join = /^\/chat\/join\/([^/]+)$/.exec(p)
  if (join) return { to: `/join/${join[1]}` }
  const topic = /^\/chat\/topic\/([^/]+)$/.exec(p)
  if (topic) return { to: `/topic/${topic[1]}` }
  const group = /^\/chat\/([^/]+)$/.exec(p)
  if (group) return { to: `/group/${group[1]}` }
  const connect = /^\/c\/([^/]+)$/.exec(p)
  if (connect) return { to: `/web?to=${encodeURIComponent(`/c/${connect[1]}`)}` }
  const task = /^\/t\/([\w-]{8,64})$/.exec(p)
  if (task) return { to: `/task/${task[1]}` }
  if (p === '/tasks') return { to: '/tasks' }
  // A page Impulse made, or a read-only link to one sent in another chat app: the page, in the signed-in web view.
  const page = /^\/(p|v)\/([A-Za-z0-9_-]{4,64})$/.exec(p)
  if (page) return { to: `/web?to=${encodeURIComponent(`/${page[1]}/${page[2]}`)}` }
  const invite = /^\/invite\/([A-Za-z0-9_-]{4,64})$/.exec(p)
  if (invite) return { to: '/', invite: invite[1]! }
  return { to: '/' }
}

/** Where a code from someone's Impulse that arrived by a tapped link waits for the chat (app/+native-intent.tsx). */
export const INCOMING = 'incoming-code'

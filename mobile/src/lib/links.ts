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

/** Where one of Impulse's own paths opens inside the app: a screen of the app, or the signed-in web view. */
export function routeFor(path: string): { screen: 'chat' } | { screen: 'group'; id: string } | { screen: 'web'; to: string } | { screen: 'browser' } {
  const p = path.split('?')[0]!.replace(/\/$/, '') || '/'
  if (p === '/' || p === '/chat' || p === '/chats') return { screen: 'chat' }
  const g = /^\/chat\/([^/]+)$/.exec(p)
  if (g && g[1] !== 'join') return { screen: 'group', id: decodeURIComponent(g[1]!) }
  // Media is signed and needs no sign-in: the phone's own viewer or browser shows it best.
  if (p.startsWith('/m/')) return { screen: 'browser' }
  return { screen: 'web', to: path }
}

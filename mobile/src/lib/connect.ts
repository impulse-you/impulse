// Connecting an account (Google and the others) from the app. A service's own sign-in refuses to run inside an
// app, so it happens in the phone's browser: the app asks Impulse for a link that works once, for a minute, and
// opens it there. The browser shows whose Impulse it is and asks before it signs in (src/web/applink.ts), goes
// through the service's sign-in, and ends on a page that says the tab can be closed. The app looks again at what
// is connected when it comes back to the front.
import * as WebBrowser from 'expo-web-browser'
import { api } from './api'

/** Where the browser lands when the connecting is over. */
const DONE = '/app/done'

export async function connectAccount(provider: string): Promise<void> {
  await openInBrowser(`/api/connect/${encodeURIComponent(provider)}?back=${encodeURIComponent(DONE)}`)
}

/** Opens one of Impulse's own pages in the phone's browser, signed in by a link that works once. */
export async function openInBrowser(path: string): Promise<void> {
  const r = await api<{ url: string }>('/session/link', { to: path })
  await WebBrowser.openBrowserAsync(r.url)
}

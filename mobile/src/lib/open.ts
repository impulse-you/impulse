// Opening a link from the app. Most links leave for the phone's browser. A link to one of Impulse's own pages (a
// vault form, a private file, a settings page) needs the person signed in on the web, so it opens inside the app,
// in a web view that is signed in for an hour by the app's own session (app/web.tsx). A link that has a screen of
// its own here (the chat, a group) goes to that screen.
import { Linking } from 'react-native'
import { router } from 'expo-router'
import { openInBrowser } from './connect'
import { ownPath, routeFor } from './links'

export function openLink(url: string) {
  const path = ownPath(url)
  if (path === undefined) return void Linking.openURL(url).catch(() => undefined)
  const r = routeFor(path)
  if (r.screen === 'chat') return void router.navigate('/')
  if (r.screen === 'group') return void router.push({ pathname: '/group/[id]', params: { id: r.id } })
  if (r.screen === 'browser') return void Linking.openURL(url).catch(() => undefined)
  if (r.screen === 'app') return void router.push(r.to)
  // A connect link Impulse sent in the chat: the same way as Connect in Settings.
  if (r.screen === 'connect') return void openInBrowser(r.to).catch(() => undefined)
  router.push({ pathname: '/web', params: { to: r.to } })
}

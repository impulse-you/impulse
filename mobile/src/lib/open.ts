// Opening a link from the app. A link to somewhere else leaves for the phone's browser. A link to one of Impulse's
// own pages (a vault form, a file Impulse made, a settings page) needs the person signed in on the web, so it opens
// inside the app, in a web view that is signed in for an hour by the app's own session (app/web.tsx). A document or
// a video opens in a browser sheet over the app. A link that has a screen of its own here (the chat, a group) goes
// to that screen.
import { Linking } from 'react-native'
import { router } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { openInBrowser } from './connect'
import { filePlace, ownPath, routeFor } from './links'
import { filesUrl } from './places'

export function openLink(url: string) {
  // A page Impulse made, on Impulse's files address: held in the app at its place on the app's own address, signed in
  // there, as a page of the app's own is.
  const file = filePlace(url, filesUrl())
  if (file) return void router.push({ pathname: '/web', params: { to: file } })
  const path = ownPath(url)
  if (path === undefined) return void Linking.openURL(url).catch(() => undefined)
  const r = routeFor(path)
  if (r.screen === 'chat') return void router.navigate('/')
  if (r.screen === 'group') return void router.push({ pathname: '/group/[id]', params: { id: r.id } })
  if (r.screen === 'topic') return void router.push({ pathname: '/topic/[id]', params: { id: r.id } })
  if (r.screen === 'task') return void router.push({ pathname: '/task/[id]', params: { id: r.id } })
  // A document or a video Impulse keeps: shown in a browser sheet over the app, which the phone's Back or Done
  // closes, so the person never leaves the conversation.
  if (r.screen === 'browser') return void WebBrowser.openBrowserAsync(url).catch(() => Linking.openURL(url).catch(() => undefined))
  if (r.screen === 'app') return void router.push(r.to)
  // A connect link Impulse sent in the chat: the same way as Connect in Settings.
  if (r.screen === 'connect') return void openInBrowser(r.to).catch(() => undefined)
  router.push({ pathname: '/web', params: { to: r.to } })
}

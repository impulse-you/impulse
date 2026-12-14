// Opening a link from the app. A task's own address opens its screen; a file the person sent opens in the phone's own
// viewer; anything on the web opens in a browser sheet over the app, which Back or Done closes, so the person never
// leaves the conversation.
import { Linking } from 'react-native'
import { router } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'

export function openLink(url: string) {
  const task = url.match(/^\/task\/([\w-]+)$/)
  if (task) return void router.push({ pathname: '/task/[id]', params: { id: task[1]! } })
  if (url === '/' || url === '/chat') return void router.navigate('/')
  if (/^https?:\/\//i.test(url)) return void WebBrowser.openBrowserAsync(url).catch(() => Linking.openURL(url).catch(() => undefined))
  void Linking.openURL(url).catch(() => undefined)
}

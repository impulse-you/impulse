// Notifications on this phone. Impulse sends them to the token this phone registers: through Firebase on Android
// (src/web/fcm.ts on the server), and through Apple's push service on an iPhone (src/web/apns.ts), so the phone says
// which it is. Turning them on is three things in order: the channel they arrive in, the phone's own
// question, and the token given to Impulse. The app asks once, right after sign-in, and after that only when the
// person turns them on in Settings.
//
// Expo Go cannot receive notifications from a server, and loading the library there only prints an error, so the
// library is loaded only in the app's own build. Everything here answers "unavailable" in Expo Go.
import { Linking, Platform } from 'react-native'
import { isRunningInExpoGo } from 'expo'
import { api } from './api'
import { API } from './env'
import { openLink } from './open'
import { stateOf, type NotifyState } from './notify-state'
import { kept, PERSON } from './store'

/** The channel on the phone these arrive in: the id the server names (src/web/fcm.ts CHANNEL). */
const CHANNEL = 'messages'
/** The token this phone gave Impulse, kept so it can be taken back at sign-out and compared when it changes. */
const TOKEN = `${PERSON}push-token`
/** Whether the server said it can send, as of the last registering. */
const SERVER_ON = `${PERSON}push-on`
/** The person was asked once after signing in (or chose in Settings): the app does not ask by itself again. */
const ASKED = `${PERSON}push-asked`

export const supported = () => !isRunningInExpoGo()

type Lib = typeof import('expo-notifications')
let lib: Lib | undefined
/** The notifications library, in the app's own build only. */
function notifications(): Lib | undefined {
  if (!supported()) return undefined
  // Loaded here and not at the top of the file: in Expo Go the import itself prints an error.
  return (lib ??= require('expo-notifications') as Lib)
}

/** Makes the channel and says what to do with a notification that arrives while the app is in front. */
export function setUp() {
  const n = notifications()
  if (!n) return
  // The server sends nothing while the chat is on screen, so one that arrives is for another screen: it is shown.
  n.setNotificationHandler({ handleNotification: async () => ({ shouldPlaySound: true, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }) })
  void n.setNotificationChannelAsync(CHANNEL, { name: 'Messages', importance: n.AndroidImportance.HIGH }).catch(() => undefined)
}

async function register(n: Lib): Promise<boolean> {
  const token = (await n.getDevicePushTokenAsync()).data as string
  const r = await api<{ on?: boolean }>('/push/device', { token, platform: Platform.OS === 'ios' ? 'ios' : 'android' })
  await Promise.all([kept.set(TOKEN, token), kept.set(SERVER_ON, !!r.on)])
  return !!r.on
}

/** Where notifications stand on this phone right now. */
export async function notifyState(): Promise<NotifyState> {
  const n = notifications()
  if (!n) return 'unavailable'
  const [p, token, serverOn] = await Promise.all([n.getPermissionsAsync(), kept.get<string>(TOKEN), kept.get<boolean>(SERVER_ON)])
  return stateOf({ supported: true, granted: p.granted, canAskAgain: p.canAskAgain, registered: !!token, serverOn: serverOn !== false })
}

/**
 * Turns notifications on: asks the phone if it has not been asked, then registers this phone with Impulse. When
 * the phone will not ask again, its own settings are opened, since that is the only place left to allow them.
 */
export async function turnOn(): Promise<NotifyState> {
  const n = notifications()
  if (!n) return 'unavailable'
  await kept.set(ASKED, true)
  // The channel comes first: on Android 13 and later the phone's question is not shown without one.
  await n.setNotificationChannelAsync(CHANNEL, { name: 'Messages', importance: n.AndroidImportance.HIGH })
  let p = await n.getPermissionsAsync()
  if (!p.granted && p.canAskAgain) p = await n.requestPermissionsAsync()
  if (!p.granted) {
    if (!p.canAskAgain) void Linking.openSettings().catch(() => undefined)
    return stateOf({ supported: true, granted: false, canAskAgain: p.canAskAgain, registered: false, serverOn: true })
  }
  try {
    const serverOn = await register(n)
    return stateOf({ supported: true, granted: true, canAskAgain: true, registered: true, serverOn })
  } catch {
    // No token (no Google services on this phone) or no connection: nothing was turned on.
    return 'off'
  }
}

/** Turns them off for this phone: Impulse forgets its token. The phone's own setting is left as it is. */
export async function turnOff(): Promise<NotifyState> {
  const token = await kept.get<string>(TOKEN)
  if (token) await api('/push/device/remove', { token }).catch(() => undefined)
  await Promise.all([kept.remove(TOKEN), kept.set(ASKED, true)])
  return notifyState()
}

/**
 * Called when the app opens signed in. The first time, it asks (the phone's question right after sign-in, as the
 * welcome says "notifications are on"). After that it only keeps the token fresh for a phone that already has
 * them on, and never asks by itself again.
 */
export async function onOpen(): Promise<void> {
  const n = notifications()
  if (!n) return
  if (!(await kept.get<boolean>(ASKED))) return void (await turnOn().catch(() => undefined))
  if (!(await kept.get<string>(TOKEN))) return
  const p = await n.getPermissionsAsync()
  if (p.granted) await register(n).catch(() => undefined)
}

/** Before signing out: Impulse forgets this phone, so the next person to sign in here gets none of the last one's. */
export async function forgetPhone(): Promise<void> {
  const token = await kept.get<string>(TOKEN)
  if (token) await api('/push/device/remove', { token }).catch(() => undefined)
}

/** Clears what is on the lock screen once the person is looking at the chat. */
export function clearShown() {
  void notifications()?.dismissAllNotificationsAsync().catch(() => undefined)
}

/**
 * Listens for a token that changed while the app runs, and for taps on a notification (also the tap that opened
 * the app). A tap goes where the notification says: the chat, or a group. Answers how to stop listening.
 */
export function listen(): () => void {
  const n = notifications()
  if (!n) return () => undefined
  const open = (r: import('expo-notifications').NotificationResponse | null | undefined) => {
    if (!r) return
    const c = r.notification.request.content.data as { url?: unknown } | null
    const t = r.notification.request.trigger as { remoteMessage?: { data?: { url?: unknown } } } | null
    const url = typeof c?.url === 'string' ? c.url : typeof t?.remoteMessage?.data?.url === 'string' ? t.remoteMessage.data.url : '/chat'
    // Only a place inside Impulse: a notification cannot send the app anywhere else.
    if (url.startsWith('/') && !url.startsWith('//')) openLink(`${API}${url}`)
  }
  void n.getLastNotificationResponseAsync().then(open).catch(() => undefined)
  const tapped = n.addNotificationResponseReceivedListener(open)
  const changed = n.addPushTokenListener(() => void onOpen().catch(() => undefined))
  return () => {
    tapped.remove()
    changed.remove()
  }
}

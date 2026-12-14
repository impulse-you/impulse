// Notifications on this phone. With no server, every notification is one the app schedules itself: a reminder at its
// time, a task that finished while the person was elsewhere, the morning brief. Turning them on is the channel they
// arrive in and the phone's own question; turning them off in Settings stops Impulse scheduling any.
//
// Expo Go prints an error when the library is loaded and cannot be relied on for them, so the library is loaded only
// in the app's own build. Everything here answers "unavailable" in Expo Go, and reminders then arrive in the chat.
import { Linking } from 'react-native'
import { isRunningInExpoGo } from 'expo'
import { router } from 'expo-router'
import { notForLockScreen } from '@shared/sensitive'
import { stateOf, type NotifyState } from './notify-state'
import { kept } from './store'

/** The channel on the phone these arrive in. */
const CHANNEL = 'messages'
/** The person turned them off in Impulse's Settings. */
const OFF = 'notify:off'
/** The person was asked once (or chose in Settings): the app does not ask by itself again. */
const ASKED = 'notify:asked'

export const supported = () => !isRunningInExpoGo()

type Lib = typeof import('expo-notifications')
let lib: Lib | undefined
function notifications(): Lib | undefined {
  if (!supported()) return undefined
  // Loaded here and not at the top of the file: in Expo Go the import itself prints an error.
  return (lib ??= require('expo-notifications') as Lib)
}

/** Makes the channel and shows one that arrives while the app is open (a reminder due now). */
export function setUp() {
  const n = notifications()
  if (!n) return
  n.setNotificationHandler({ handleNotification: async () => ({ shouldPlaySound: true, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }) })
  void n.setNotificationChannelAsync(CHANNEL, { name: 'Messages', importance: n.AndroidImportance.HIGH }).catch(() => undefined)
}

export async function notifyState(): Promise<NotifyState> {
  const n = notifications()
  if (!n) return 'unavailable'
  const [p, off] = await Promise.all([n.getPermissionsAsync(), kept.get<boolean>(OFF)])
  return stateOf({ supported: true, granted: p.granted, canAskAgain: p.canAskAgain, registered: !off, serverOn: true })
}

/** Turns them on: asks the phone if it has not been asked, or opens its settings when it will not ask again. */
export async function turnOn(): Promise<NotifyState> {
  const n = notifications()
  if (!n) return 'unavailable'
  await Promise.all([kept.set(ASKED, true), kept.remove(OFF)])
  // The channel comes first: on Android 13 and later the phone's question is not shown without one.
  await n.setNotificationChannelAsync(CHANNEL, { name: 'Messages', importance: n.AndroidImportance.HIGH })
  let p = await n.getPermissionsAsync()
  if (!p.granted && p.canAskAgain) p = await n.requestPermissionsAsync()
  if (!p.granted && !p.canAskAgain) void Linking.openSettings().catch(() => undefined)
  return notifyState()
}

/** Turns them off in Impulse: nothing more is scheduled, and what was is taken back. */
export async function turnOff(): Promise<NotifyState> {
  await Promise.all([kept.set(OFF, true), kept.set(ASKED, true)])
  await notifications()?.cancelAllScheduledNotificationsAsync().catch(() => undefined)
  return notifyState()
}

/** The first time the app opens, asks once. After that it never asks by itself again. */
export async function onOpen(): Promise<void> {
  if (!notifications() || (await kept.get<boolean>(ASKED))) return
  await turnOn().catch(() => undefined)
}

/** Clears what is on the lock screen once the person is looking at the chat. */
export function clearShown() {
  void notifications()?.dismissAllNotificationsAsync().catch(() => undefined)
}

/**
 * Schedules one notification (at `at`, or now). What Impulse starts itself must be fit for a locked screen: words that
 * name something private are replaced by `neutral` (shared/sensitive.ts notForLockScreen). A reminder the person set
 * goes in their own words (`theirs`). Answers the id to take it back with, or nothing when none was scheduled.
 */
export async function notifyAt(o: { title?: string; body: string; at?: Date; theirs?: boolean; neutral?: string; open?: string }): Promise<string | undefined> {
  const n = notifications()
  if (!n || (await kept.get<boolean>(OFF))) return undefined
  if (!(await n.getPermissionsAsync()).granted) return undefined
  const body = o.theirs || !notForLockScreen(o.body) ? o.body : (o.neutral ?? 'Impulse has something for you.')
  return n.scheduleNotificationAsync({
    content: { title: o.title ?? 'Impulse', body, data: { url: o.open ?? '/' } },
    trigger: o.at && o.at.getTime() > Date.now() ? { type: n.SchedulableTriggerInputTypes.DATE, date: o.at, channelId: CHANNEL } : null,
  })
}

/** Cancels one notification, or several kept as one value joined by commas (a repeating reminder's next few). */
export async function cancelNotify(id: string | null | undefined): Promise<void> {
  for (const one of (id ?? '').split(',').filter(Boolean)) await notifications()?.cancelScheduledNotificationAsync(one).catch(() => undefined)
}

export async function cancelAllNotify(): Promise<void> {
  await notifications()?.cancelAllScheduledNotificationsAsync().catch(() => undefined)
}

/** A tap on a notification opens where it says, inside the app only. Answers how to stop listening. */
export function listen(): () => void {
  const n = notifications()
  if (!n) return () => undefined
  const open = (r: import('expo-notifications').NotificationResponse | null | undefined) => {
    const url = (r?.notification.request.content.data as { url?: unknown } | null)?.url
    if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return
    const task = url.match(/^\/task\/([\w-]+)$/)
    if (task) router.push({ pathname: '/task/[id]', params: { id: task[1]! } })
    else router.navigate('/')
  }
  void n.getLastNotificationResponseAsync().then(open).catch(() => undefined)
  const tapped = n.addNotificationResponseReceivedListener(open)
  return () => tapped.remove()
}

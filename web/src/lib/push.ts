// Notifications for Chat (issue #172, part 2). The service worker (/sw.js) shows them; this page asks for
// permission (only after a tap, as iPhones require), subscribes with the server's public key and tells the
// server where to send. A subscription belongs to this signed-in session: signing out ends it.
import { api } from '@/lib/api'

export type PushState = 'unsupported' | 'default' | 'granted' | 'denied'

export const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

export function pushState(): PushState {
  if (!pushSupported()) return 'unsupported'
  return Notification.permission as PushState
}

let registration: Promise<ServiceWorkerRegistration | undefined> | undefined
/** The service worker, registered once. It has no fetch handler: it never serves pages, only notifications. */
export function worker(): Promise<ServiceWorkerRegistration | undefined> {
  if (!pushSupported()) return Promise.resolve(undefined)
  registration ??= navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined)
  return registration
}

const b64 = (s: string) => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4)
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

/**
 * How long each step may take before it is given up on. A browser can leave one unanswered for ever: Samsung
 * Internet's installed app stayed on "Turning on…" with nothing reaching the server (2026-12-07). The permission
 * step waits for a person to answer, so it is the longest.
 */
export const pushWaits = { permission: 60_000, worker: 15_000, subscribe: 20_000 }
export type PushStep = keyof typeof pushWaits

/** A step the browser did not finish in its time. */
export class PushStuck extends Error {
  readonly step: PushStep
  constructor(step: PushStep) {
    super(`Notifications did not turn on: the browser did not finish ${step}.`)
    this.step = step
  }
}

function within<T>(step: PushStep, p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      // Which step stuck is told to the server (no more than its name), so it can be looked into.
      void api('/push/stuck', { step }).catch(() => {})
      reject(new PushStuck(step))
    }, pushWaits[step])
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)))
  })
}

/** Asks the person (after a tap) and subscribes. Answers the permission they gave; a step that never ends throws PushStuck. */
export async function turnOn(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported'
  const got = await within('permission', Notification.requestPermission())
  if (got !== 'granted') return got as PushState
  await subscribe()
  return 'granted'
}

/** Subscribes this device (again) and tells the server. Safe to call on every open: it repeats nothing new. */
export async function subscribe(): Promise<boolean> {
  const reg = await within('worker', worker())
  if (!reg || Notification.permission !== 'granted') return false
  const { key } = await api<{ key: string | null }>('/push/key')
  if (!key) return false
  let sub = await reg.pushManager.getSubscription()
  // A subscription made with another key (the keys were changed) cannot be used: make a new one.
  const was = sub?.options.applicationServerKey
  if (sub && was && btoa(String.fromCharCode(...new Uint8Array(was))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key) {
    await sub.unsubscribe().catch(() => {})
    sub = null
  }
  sub ??= await within('subscribe', reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) }))
  await api('/push/subscribe', sub.toJSON())
  return true
}

/** This browser stops getting Impulse's notifications (a phone's browser tab, where Chat is not offered). */
export async function dropHere(): Promise<void> {
  if (!pushSupported()) return
  const reg = await navigator.serviceWorker.getRegistration('/').catch(() => undefined)
  const sub = await reg?.pushManager.getSubscription().catch(() => null)
  if (!sub) return
  await api('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {})
  await sub.unsubscribe().catch(() => {})
}

/** How to allow notifications after saying no, by device. */
export function howToAllow(ua = navigator.userAgent): string {
  if (/iPhone|iPad|iPod/.test(ua)) return 'Open the iPhone Settings app, then Notifications, then Impulse, and turn on Allow Notifications.'
  if (/Android/.test(ua)) return 'Press and hold the Impulse icon, tap App info, then Notifications, and turn them on.'
  return "Click the icon at the left of the address bar, then allow Notifications for this site."
}

// Adding Impulse to the phone's home screen, so it opens like an app: its own icon, no browser bar.
//
// Android (Chrome, Edge, Samsung Internet) offers a real install dialog, but only through an event the browser
// fires once, soon after the page loads; it is kept here so a button can use it later. iPhone and iPad have no
// such dialog: the person adds it themselves from the Share menu, so they are shown how.
import { useSyncExternalStore } from 'react'

interface InstallPrompt extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let offered: InstallPrompt | undefined
let installed = false
/**
 * After the install dialog is accepted, whether the app can be opened yet. Accepting it only starts the
 * install: the phone takes anything from a few seconds to a minute to put the app in place, and until then a
 * link meant for the app finds only browsers (seen: "Open Impulse" brought up a list of browsers to choose
 * from). So nothing is offered to open until the browser itself says the app is there. 'unknown' when it
 * cannot say, or has not said after a long wait: then the person is pointed to their list of apps instead.
 */
let installing: 'no' | 'waiting' | 'unknown' = 'no'
let watch: ReturnType<typeof setInterval> | undefined
function watchForIt(everyMs = 1500, forMs = 90_000) {
  const can = typeof (navigator as Navigator & { getInstalledRelatedApps?: unknown }).getInstalledRelatedApps === 'function'
  installing = can ? 'waiting' : 'unknown'
  changed()
  if (!can) return
  const until = Date.now() + forMs
  clearInterval(watch)
  watch = setInterval(() => {
    void lookForInstall().then(() => {
      if (installedHere === true || Date.now() > until) {
        clearInterval(watch)
        if (installedHere !== true) installing = 'unknown'
        changed()
      }
    })
  }, everyMs)
}
/** Whether Impulse is installed on this device, where the browser can say (Chrome on Android); undefined where it cannot (an iPhone). */
let installedHere: boolean | undefined

/** Asks the browser whether the app is on this device. Chrome on Android answers; others have no such question. */
async function lookForInstall() {
  const ask = (navigator as Navigator & { getInstalledRelatedApps?: () => Promise<Array<{ platform: string }>> }).getInstalledRelatedApps
  if (!ask) return
  try {
    const found = (await ask.call(navigator)).some((a) => a.platform === 'webapp')
    if (found !== installedHere) {
      installedHere = found
      changed()
    }
  } catch {
    // No answer: left as unknown.
  }
}
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((l) => l())

/** Starts listening. Called once, as early as the app starts, because the browser's offer is not repeated. */
export function watchInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // keep the browser's own banner back; the button in Settings asks instead
    offered = e as InstallPrompt
    changed()
  })
  window.addEventListener('appinstalled', () => {
    installed = true
    offered = undefined
    changed()
    // The phone's word that it is done: look at once, without waiting for the next turn of the watch.
    void lookForInstall()
  })
  window.matchMedia('(display-mode: standalone)').addEventListener('change', changed)
  // Installed or removed while the page was in the background: look again when it comes back.
  void lookForInstall()
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void lookForInstall() })
}

/** Already opened from the home screen. */
export const runningAsApp = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true

export type Platform = 'ios' | 'android' | 'other'
export function platform(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): Platform {
  // An iPad says it is a Mac; it is told apart by its touch screen.
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  return 'other'
}

/**
 * Which browser's own steps to show. Safari moved Share behind a "more" button in iOS 26; Chrome on iPhone
 * keeps it in the address bar; other iPhone browsers have it somewhere in their menu.
 */
export type Browser = 'safari26' | 'safari' | 'chrome-ios' | 'other-ios' | 'android'
export function browser(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): Browser {
  if (platform(ua, touchPoints) !== 'ios') return 'android'
  if (/CriOS/i.test(ua)) return 'chrome-ios'
  if (/FxiOS|EdgiOS|OPiOS|DuckDuckGo|Brave/i.test(ua)) return 'other-ios'
  // Safari reports its own version; the system version in the same string stopped moving at 18.
  const v = Number(ua.match(/Version\/(\d+)/)?.[1] ?? 0)
  return v >= 26 ? 'safari26' : 'safari'
}

/** A browser inside another app (WhatsApp, Instagram, Gmail) cannot add to the home screen: the page has to be opened in the phone's own browser first. */
export const insideAnotherApp = (ua = navigator.userAgent) => /\b(WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\/|GSA\/|Snapchat|LinkedInApp|; wv\))/i.test(ua)

export interface InstallState {
  /** Nothing to offer: already running from the home screen, or just installed. */
  done: boolean
  platform: Platform
  /** The browser's own install dialog is on hand (Android, and Chrome on a computer). */
  canPrompt: boolean
  inApp: boolean
  /** Installed on this device, when the browser can tell (see lookForInstall). */
  installedHere?: boolean
  /** Just installed, and the browser confirms it is in place: it can be opened now. */
  ready: boolean
  /** Just installed, but the browser cannot confirm it (or has not, after a long wait): open it from the list of apps. */
  unsure: boolean
}

/**
 * Whether to offer "Add to Home Screen" here. What this device says comes first: a browser that offers to
 * install the app, or says it is not installed, is believed over anything remembered (someone who removed
 * the app is offered it again). Only where the device cannot tell, as on an iPhone, does what the account
 * remembers decide.
 */
export function shouldOffer(s: Pick<InstallState, 'done' | 'canPrompt' | 'installedHere' | 'platform'>, remembered: boolean | undefined): boolean {
  if (s.done) return false
  if (s.canPrompt) return true
  if (s.installedHere === true) return false
  // A computer has the option only when its browser can install the app.
  if (s.platform === 'other') return false
  if (s.installedHere === false) return true
  return !remembered
}

/**
 * Whether to offer "Open" in place of "Add": the page is open in the browser on a phone that says the app is
 * installed. Only Android can say that, and only Android can open the app from a link; an iPhone can do neither.
 */
export const shouldOfferOpen = (s: Pick<InstallState, 'done' | 'installedHere' | 'platform'>): boolean => !s.done && s.installedHere === true && s.platform === 'android'

/** Whether "Add to Home Screen" belongs in the account menu: on any phone not running it as an app, so there is always a way back to it. */
export const offerInMenu = (s: Pick<InstallState, 'done' | 'canPrompt' | 'installedHere' | 'platform'>): boolean => !s.done && s.installedHere !== true && (s.canPrompt || s.platform !== 'other')

const asks = new Set<() => void>()
/** Someone tapped "Add to Home Screen" (in Settings or in the menu): the one place that shows the dialogs answers. */
export const requestInstall = () => asks.forEach((a) => a())
export const onInstallRequest = (f: () => void) => (asks.add(f), () => void asks.delete(f))

let snapshot: InstallState | undefined
function state(): InstallState {
  const next: InstallState = { done: installed || runningAsApp(), platform: platform(), canPrompt: !!offered, inApp: insideAnotherApp(), ready: installing !== 'no' && installedHere === true, unsure: installing === 'unknown' && installedHere !== true, ...(installedHere === undefined ? {} : { installedHere }) }
  // The same object while nothing changed, as useSyncExternalStore requires.
  if (!snapshot || snapshot.done !== next.done || snapshot.canPrompt !== next.canPrompt || snapshot.platform !== next.platform || snapshot.inApp !== next.inApp || snapshot.installedHere !== next.installedHere || snapshot.ready !== next.ready || snapshot.unsure !== next.unsure) snapshot = next
  return snapshot
}

export function useInstall(): InstallState {
  return useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), state)
}

/** Shows the browser's install dialog. True when the person agreed. */
export async function askToInstall(): Promise<boolean> {
  const p = offered
  if (!p) return false
  await p.prompt()
  const { outcome } = await p.userChoice
  // The browser allows one use per offer.
  offered = undefined
  if (outcome === 'accepted') {
    installed = true
    watchForIt()
  }
  changed()
  return outcome === 'accepted'
}

/**
 * A link that opens the installed app from the browser on Android. An ordinary link to our own pages stays
 * in the browser; an Android "intent" link asks the phone to open the address with the app that handles it,
 * which for our pages is the installed Impulse. If nothing takes it, the browser loads the same page instead.
 */
export function openAppLink(origin = location.origin, path = '/settings'): string {
  const u = new URL(path, origin)
  return `intent://${u.host}${u.pathname}#Intent;scheme=${u.protocol.replace(':', '')};action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;S.browser_fallback_url=${encodeURIComponent(u.href)};end`
}

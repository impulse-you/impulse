// Adding Impulse to the phone's home screen, so it opens like an app: its own icon, no browser bar.
//
// Offered on phones only, whenever Impulse is open in the browser, and never once it is open as the app. Nothing
// tries to tell whether it is already installed: an iPhone cannot say, and Chrome's answer proved unreliable.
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
    offered = undefined
    changed()
  })
  window.matchMedia('(display-mode: standalone)').addEventListener('change', changed)
}

/**
 * Where to land once signed in: the page asked for in ?next= (same site only), else the start of the app. In a
 * browser a chat address is not kept: a browser starts on Settings and only the installed app starts on Chat
 * (owner, 2026-12-03). A group's invite link is kept, since joining works in any browser.
 */
export function afterSignIn(next: string | undefined, app = runningAsApp()): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/'
  if (!app && /^\/chats?(\/(?!join\/)|$|\?)/.test(next)) return '/'
  return next
}
/** Already opened from the home screen. */
export const runningAsApp = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true

export type Platform = 'ios' | 'android' | 'other'
/**
 * Which phone this really is. A computer imitating a phone (Chrome's device view in DevTools) changes the user
 * agent and adds touch, but not navigator.platform, which still names the computer ("Linux x86_64", "Win32",
 * "MacIntel"); the owner saw the option there (2026-12-01). So the platform must agree: an ARM chip for
 * Android, an iPhone or iPad for iOS. A Mac imitating an iPad says "MacIntel" like a real iPad, but its Chrome
 * also has navigator.userAgentData, which no browser on an iPhone or iPad has (they are all Safari underneath).
 */
export function platform(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints, chip = navigator.platform, desktopChrome = 'userAgentData' in navigator): Platform {
  // An iPad says it is a Mac; it is told apart by its touch screen.
  if ((/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) && /^(iPhone|iPad|iPod|MacIntel)$/.test(chip) && !desktopChrome) return 'ios'
  if (/Android/i.test(ua) && !/x86|i[3-6]86|Win|Mac/i.test(chip)) return 'android'
  return 'other'
}

/**
 * Which iPhone browser's own steps to show (only an iPhone needs steps). Safari moved Share behind a "more" button in iOS 26; Chrome on iPhone
 * keeps it in the address bar; other iPhone browsers have it somewhere in their menu.
 */
export type Browser = 'safari26' | 'safari' | 'chrome-ios' | 'other-ios'
export function browser(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): Browser {
  if (/CriOS/i.test(ua)) return 'chrome-ios'
  if (/FxiOS|EdgiOS|OPiOS|DuckDuckGo|Brave/i.test(ua)) return 'other-ios'
  // Safari reports its own version; the system version in the same string stopped moving at 18.
  const v = Number(ua.match(/Version\/(\d+)/)?.[1] ?? 0)
  return v >= 26 ? 'safari26' : 'safari'
}

/** A browser inside another app (WhatsApp, Instagram, Gmail) cannot add to the home screen: the page has to be opened in the phone's own browser first. */
export const insideAnotherApp = (ua = navigator.userAgent) => /\b(WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\/|GSA\/|Snapchat|LinkedInApp|; wv\))/i.test(ua)

export interface InstallState {
  /** Open as the app, from the home screen. */
  done: boolean
  platform: Platform
  /** The browser's own install dialog is on hand (Chrome and its kin on Android). */
  canPrompt: boolean
  inApp: boolean
}

/**
 * Whether Chat is offered here (issue #172): in the installed app on any device, and in a computer's browser,
 * which can show notifications. Never in a phone's or tablet's browser, where it could not alert anyone: there
 * the person is offered Add to Home Screen instead, which brings Chat.
 */
export const canChat = (s: Pick<InstallState, 'done' | 'platform'> = { done: runningAsApp(), platform: platform() }): boolean => s.done || s.platform === 'other'

/** Whether to offer it: on a phone, in the browser. Not on a computer, and not inside the app itself. */
export const shouldOffer = (s: Pick<InstallState, 'done' | 'platform'>): boolean => !s.done && s.platform !== 'other'

/**
 * What to say when someone taps Install on Android and the browser has no install dialog to show. Chrome (and
 * Edge and Samsung Internet, which say "Chrome" too) shows it only while the app is not installed, so then it
 * is already on the phone; other browsers cannot install it at all.
 */
export function noDialogNote(ua = navigator.userAgent, inApp = insideAnotherApp(ua)): string {
  if (inApp) return 'This page is open inside another app. Open it in Chrome to install Impulse.'
  // Samsung Internet offers its dialog once and may answer "accepted" without installing, so it is never assumed
  // installed: its own menu's steps are given instead (owner, 2026-12-07).
  if (samsungInternet(ua)) return SAMSUNG_STEPS
  if (/Chrome\//.test(ua) && !/Firefox|FxiOS|OPR\//.test(ua)) return 'Impulse is already installed on this phone. Open it from your apps.'
  return 'To install Impulse, open this page in Chrome.'
}

/** Samsung Internet, which says "Chrome" too. */
export const samsungInternet = (ua = navigator.userAgent) => /SamsungBrowser\//.test(ua)

const SAMSUNG_STEPS = 'To install Impulse, tap the menu (☰) at the bottom of Samsung Internet, then Add page to, then Home screen.'

/**
 * Whether the browser says the app was installed within `ms`. Agreeing to the install dialog is not the install:
 * the browser may still show screens of its own (Samsung shows Play Protect's), so only this event says it is done.
 */
export function installedWithin(ms: number): Promise<boolean> {
  return new Promise((done) => {
    const yes = () => (clearTimeout(t), done(true))
    const t = setTimeout(() => (window.removeEventListener('appinstalled', yes), done(false)), ms)
    window.addEventListener('appinstalled', yes, { once: true })
  })
}

const asks = new Set<() => void>()
/** Someone tapped Install: the one place that shows the dialogs answers. */
export const requestInstall = () => asks.forEach((a) => a())
export const onInstallRequest = (f: () => void) => (asks.add(f), () => void asks.delete(f))

let snapshot: InstallState | undefined
function state(): InstallState {
  const next: InstallState = { done: runningAsApp(), platform: platform(), canPrompt: !!offered, inApp: insideAnotherApp() }
  // The same object while nothing changed, as useSyncExternalStore requires.
  if (!snapshot || snapshot.done !== next.done || snapshot.canPrompt !== next.canPrompt || snapshot.platform !== next.platform || snapshot.inApp !== next.inApp) snapshot = next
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
  changed()
  return outcome === 'accepted'
}

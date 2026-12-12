// Back, as a phone means it (issue #197). In WhatsApp the Back button (Android) and the swipe from the left
// edge (iPhone) first close whatever is open on top of the chat (a menu, the photo viewer, a sheet) and only
// then leave the chat. A web app gets that by making each of those an entry in the browser's history: Back
// pops the entry, and the thing closes.
//
// Also here: which way the screen should move between the chat list and a chat, for the slide between them.
import { PHONE } from '@/lib/width'
import { useEffect, useRef } from 'react'
import { useRouter } from '@tanstack/react-router'
import { REOPEN_KEY } from '@/lib/keys'

interface Entry { close: () => void; popped: boolean; pushed: boolean; cancelled: boolean; /** The page its step was added on. */ path?: string }
/** What is open over the chat, the newest last: Back closes the last one. */
const stack: Entry[] = []
/** Back steps we took ourselves (to tidy away the entry of something closed another way): not the person's. */
let ours = 0
const waiting: Array<() => void> = []
let listening = false
/** Which way the history last moved (from TanStack's own reading of it, made just before ours): -1 back, 1 forward. */
let moved = -1
function onPop() {
  if (ours > 0) {
    ours--
    return void waiting.shift()?.()
  }
  const top = stack.pop()
  if (top) {
    top.popped = true
    top.close()
    return
  }
  // Back landed on a step a panel added on a page the person has since left (a chat opened from Starred): the panel
  // is gone, so the step is passed over at once rather than taking a press of its own. Forward passes it the same way,
  // onwards (review of PR #243: stepping back there sent Forward straight back, so the chat could not be reopened).
  if ((window.history.state as { overlay?: boolean } | null)?.overlay) stepBack(() => (moved > 0 ? window.history.forward() : window.history.back()))
}
/**
 * History steps happen one after another, never together. A browser works out a step back from where it was
 * asked, not from where it is by the time it acts: one thing closing (a step back) while another opens (a new
 * entry) in the same moment would leave the new one without an entry of its own, and its close would then
 * step out of the chat.
 */
let queue: Promise<void> = Promise.resolve()
const stepBack = (back: () => void) =>
  (queue = queue.then(
    () =>
      new Promise<void>((done) => {
        let over = false
        const fin = () => {
          if (over) return
          over = true
          done()
        }
        ours++
        waiting.push(fin)
        back()
        // Should the browser never report the step, nothing waits for ever and no later Back is swallowed.
        window.setTimeout(() => {
          if (over) return
          ours = Math.max(0, ours - 1)
          const at = waiting.indexOf(fin)
          if (at >= 0) waiting.splice(at, 1)
          fin()
        }, 500)
      }),
  ))

/**
 * Runs `fn` once every history step already asked for has happened. A page load started before a step back finishes
 * is cancelled by that step (review of PR #243: Add to calendar's file, opened as its sheet closed).
 */
export const afterHistory = (fn: () => void): void => void (queue = queue.then(fn))

/**
 * From one screen to the next (the message menu to Info, the attach panel to Location): the first closes, its step
 * back is taken and the page is drawn without it, and only then does the next open. An iPhone keeps a picture of the
 * page for its swipe back as the next screen's step is made, and the screen runs a frame behind the page: opened in
 * the same moment, that picture still showed the menu over the chat (the owner's recording, 2026-12-05).
 */
export function handOff(close: () => void, open: () => void): void {
  close()
  // After the close's own step back, which it asks for as it goes, just after this.
  window.setTimeout(() => afterHistory(() => void requestAnimationFrame(() => requestAnimationFrame(open))), 0)
}

/**
 * While `open`, Back closes it (calls `onClose`) and goes no further. Closing it any other way takes its
 * entry back out of the history, so Back never has to be pressed twice. Several can be open at once (a sheet
 * over a screen over the chat): Back closes the newest, and one closing never closes another.
 */
export function useBackClose(open: boolean, onClose: () => void): void {
  const router = useRouter()
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    if (!listening) {
      listening = true
      // TanStack reads each move as Back or Forward before this hears it (its listener came first).
      router.history.subscribe(({ action }) => {
        if (action.type === 'BACK') moved = -1
        else if (action.type === 'FORWARD') moved = 1
        else if (action.type === 'GO') moved = Math.sign(action.index ?? -1) || -1
      })
      window.addEventListener('popstate', onPop)
    }
    const entry: Entry = { close: () => close.current(), popped: false, pushed: false, cancelled: false }
    stack.push(entry)
    queue = queue.then(() => {
      if (entry.cancelled) return
      const here = router.history.location
      router.history.push(here.href, { ...here.state, overlay: true } as never)
      entry.pushed = true
      entry.path = here.pathname
    })
    return () => {
      const at = stack.indexOf(entry)
      if (at >= 0) stack.splice(at, 1)
      if (entry.popped) return
      // Closed before its entry was even made: there is nothing to take back.
      if (!entry.pushed) return void (entry.cancelled = true)
      // Closed because the person went to another page (another chat from Archived, Starred or the docked search):
      // its step is behind them now, and a step back would take them back to where they came from.
      if (router.history.location.pathname !== entry.path) return
      stepBack(() => router.history.back())
    }
  }, [open, router])
}

const chatPath = (p: string) => /^\/chat(\/|$)/.test(p)

/** Chat and the chat list have a frame of their own (components/shell.tsx): the window itself never scrolls there. */
const framed = (p: string) => chatPath(p) || p === '/chats'
const restoring = (on: boolean) => {
  try {
    window.history.scrollRestoration = on ? 'auto' : 'manual'
  } catch {
    /* a document not fully active: nothing to mark */
  }
}
/**
 * The iPhone's swipe back shows its picture of the page beneath only when that page's history step lets the
 * browser put its scroll back, or when the page on screen is scrolled exactly where that page was when it was left
 * (WebKit, ViewGestureControllerIOS.mm, beginSwipeGesture). The router keeps scroll places itself and marks every
 * step `manual`, so a page of Settings (at its top) over Settings (scrolled down to its rows) showed no picture at
 * all (the owner, 2026-12-05). The chat never met this: neither it nor its list scrolls the window, so both sit
 * at 0.
 *
 * So a step is marked `auto` whenever a page whose window scrolls is on either side of it: the browser may put
 * the scroll back first and the router then puts it in the same place. Steps from one part of the chat to another
 * (a chat over the list, a menu over a chat) stay `manual`, as they were when the picture showed on the owner's
 * phone, so the browser never moves the window under the chat (the keyboard pans it there, lib/frame.ts). The mark
 * belongs to a step and a new step takes its mark from the one it is made from, so it is set on the page being
 * left, just before the next step is made, and again once each page is shown.
 */
export function keepSwipePictures(router: { history: { push: (path: string, state?: never, o?: never) => void; location: { pathname: string } }; subscribe(e: 'onResolved', f: (e: { toLocation: { pathname: string } }) => void): unknown }): void {
  const h = router.history
  const push = h.push
  h.push = (path, state, o) => {
    let to = path
    try {
      to = new URL(path, window.location.origin).pathname
    } catch {
      /* the path itself */
    }
    restoring(!framed(h.location.pathname) || !framed(to))
    push(path, state, o)
  }
  router.subscribe('onResolved', ({ toLocation }) => restoring(!framed(toLocation.pathname)))
  // Back from another site, from the browser's cache: the router marks that step `manual` again as it comes back.
  window.addEventListener('pageshow', (e) => void (e.persisted && restoring(!framed(h.location.pathname))))
  restoring(!framed(h.location.pathname))
}

/**
 * Who made the last step in the history: the page (a row tapped, its own Back arrow), or not the page. On an
 * iPhone a step the page did not ask for can only be the phone's swipe from an edge, which moves the screen itself.
 *
 * Watching for a finger at the edge (below) is not enough to know a swipe. The finger that stops a list still
 * moving from a flick is never shown to the page, so a swipe back made while the chat was scrolling was not seen,
 * and the chat slid out a second time over the list the phone had just shown (the owner's recording, 2026-12-12).
 * What the page always knows is what it asked for itself, so that is the rule, and the edge watch is kept only for
 * the moments it does see.
 */
let lastStep: 'page' | 'other' = 'page'
let asked = false
let iphone = false
let stepsWatched = false
/** The page's own step back, from its Back arrow. Nothing has moved the screen for it, so the slide plays. */
export function backByArrow(history: { back(): void }): void {
  asked = true
  history.back()
}
/**
 * Notes each step through the history as the page's or not. `onIphone` says whether the phone moves the screen for
 * its own. Call it as the router is made, before the page is drawn: the router itself starts listening to its
 * history only once it is on screen, and listeners are told in the order they came, so this one is told first and
 * the router then works out how the screen should move from what is noted here. (A listener for the browser's own
 * popstate event comes too late: the router has decided by then.)
 */
export function watchSteps(router: { history: { subscribe(f: (e: { action: { type: string } }) => void): unknown } }, onIphone: boolean): void {
  iphone = onIphone
  if (stepsWatched) return
  stepsWatched = true
  router.history.subscribe(({ action }) => {
    // A new step, or the page replaced: only the page does those.
    if (action.type === 'PUSH' || action.type === 'REPLACE') return void (lastStep = 'page')
    lastStep = asked ? 'page' : 'other'
    asked = false
  })
}

let edgeTouchAt = 0
let edgeTouching = false
/**
 * Notes touches that start at the screen's left edge, iOS's own swipe back, or its right edge, its swipe forward (the
 * owner's recording, 2026-12-04: forward to a chat slid it in twice): both animate the screen themselves. It
 * counts from the lift, not the landing: a slow swipe, or one held before letting go, took longer than the allowance
 * from its start, so the page's own slide played on top of the phone's and the screen flickered (the owner,
 * 2026-12-04).
 */
export function watchEdgeSwipes(): void {
  // A touch from the right edge counts only once it moves inwards, or once iOS cancels it (it takes the page's touches
  // when it takes the swipe): a plain tap there (a chat row's time or unread count) still opens with the slide.
  let fromRight: number | undefined
  window.addEventListener('touchstart', (e) => {
    const t = e.touches[0]
    fromRight = undefined
    if (!t) return
    if (t.clientX < 30) (edgeTouching = true), (edgeTouchAt = Date.now())
    else if (t.clientX > window.innerWidth - 30) fromRight = t.clientX
  }, { passive: true })
  window.addEventListener('touchmove', (e) => {
    const t = e.touches[0]
    if (fromRight !== undefined && t && t.clientX < fromRight - 8) (edgeTouching = true), (edgeTouchAt = Date.now()), (fromRight = undefined)
  }, { passive: true })
  const lifted = (cancelled: boolean) => () => {
    if (cancelled && fromRight !== undefined) edgeTouching = true
    fromRight = undefined
    if (!edgeTouching) return
    edgeTouching = false
    edgeTouchAt = Date.now()
  }
  window.addEventListener('touchend', lifted(false), { passive: true })
  window.addEventListener('touchcancel', lifted(true), { passive: true })
}

/**
 * How the screen should move for a change of page: a chat slides in over the list and back out. Anything else
 * changes at once. When iOS has just moved the screen itself for an edge swipe, ours is skipped: it would
 * play a second time. On an iPhone that is every step the page did not ask for (watchSteps).
 */
export function navTypes(i: { fromLocation?: { pathname: string }; toLocation: { pathname: string }; pathChanged: boolean }): string[] | false {
  const from = i.fromLocation?.pathname
  const to = i.toLocation.pathname
  if (!i.pathChanged || !from || typeof matchMedia === 'undefined' || !matchMedia(PHONE).matches) return false
  if (edgeTouching || Date.now() - edgeTouchAt < 900) return false
  if (iphone && lastStep === 'other') return false
  if (from === '/chats' && chatPath(to)) return ['chat-in']
  if (chatPath(from) && to === '/chats') return ['chat-out']
  return false
}

/**
 * Loads the app's new build (lib/fresh.ts) from a chat with the Chats list beneath it. Loaded where it is, the new page
 * put a list of its own beneath the chat (main.tsx), on top of the one already there, so a second Back stayed on a
 * list. So the step back to that list is taken first and the page loaded there; the new page draws the list and opens
 * the chat over it again, as at launch, so the picture an iPhone shows under its swipe back is the new list too.
 * Anywhere else, or where the app does not put a list beneath a chat (Android, which goes back to the list by itself),
 * the page is simply loaded again.
 */
export function reloadOverList(listGoesBeneath: boolean): void {
  const at = window.location
  if (!listGoesBeneath || !beneath || !chatPath(at.pathname) || (window.history.state as { overlay?: boolean } | null)?.overlay) return at.reload()
  try {
    sessionStorage.setItem(REOPEN_KEY, at.pathname + at.search + at.hash)
  } catch {
    return at.reload()
  }
  stepBack(() => window.history.back())
  afterHistory(() => window.location.reload())
}

let beneath = false
/** Whether the chat list is the entry under the chat that is open: then Back is simply "go back". */
export const listBeneath = () => beneath
export function noteNav(from: string | undefined, to: string): void {
  if (chatPath(to)) beneath = from === '/chats' ? true : from && chatPath(from) ? beneath : false
  else beneath = false
}

/*
 * Android's Back from a chat the app opened straight onto (a fresh start, a notification, Android reopening the app
 * on a chat), with nothing beneath it in the app's history: Back would close the app. A close watcher hears Back
 * before the history does and opens the Chats list in the chat's place instead (the owner's Android phone,
 * 2026-12-04).
 *
 * Only there. Chrome draws its picture of the page beneath during the back gesture only for a step back through
 * the history it makes itself; a Back a close watcher takes is the page's, with no picture (the owner, 2026-12-05:
 * previews must always show). Wherever a step lies beneath (the list a chat was opened from, Settings under its
 * pages, the chat under a panel), Back is left to Chrome. Those steps were all made from a tap, so Chrome's skip of
 * steps a page made by itself (its history manipulation intervention) never passes over them.
 */
interface Watcher { onclose: (() => void) | null; destroy(): void }
type WatcherCtor = new () => Watcher
export function watchAndroidBack(router: { history: { location: { pathname: string; state: unknown }; subscribe(f: () => void): unknown }; navigate(o: { to: string; replace: boolean }): unknown }, android: boolean): void {
  const Ctor = (window as unknown as { CloseWatcher?: WatcherCtor }).CloseWatcher
  if (!android || !Ctor) return
  let w: Watcher | undefined
  // A chat on a phone, at the first step of the app's history: nothing beneath it to go back to.
  const alone = () => {
    const at = router.history.location
    return /^\/chat(\/(?!join\/)|$)/.test(at.pathname) && matchMedia(PHONE).matches && !((at.state as { __TSR_index?: number } | null)?.__TSR_index ?? 0)
  }
  const arm = () => {
    if (w) return
    try {
      w = new Ctor()
    } catch {
      return
    }
    w.onclose = () => {
      w = undefined
      if (alone()) void router.navigate({ to: '/chats', replace: true })
    }
  }
  const check = () => {
    if (alone()) arm()
    else if (w) (w.destroy(), (w = undefined))
  }
  // Every step, a panel's own included (it adds a step on the same page, so the chat is no longer alone).
  router.history.subscribe(check)
  check()
}

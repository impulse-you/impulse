// The tab's live connection to Chat (src/web/live.ts): one EventSource for the whole tab, shared by whatever shows
// chat data (the conversation, the chats list, the unread count on the Chats tab). It says only which chat changed;
// each of them then asks for what it shows, as it always has. On "ready" (a stream that has just opened, or a server
// that missed changes while it was away) everything is asked for again, so nothing said in between is missed.
//
// The stream is closed while the tab is hidden, so a phone in the background holds nothing open, and opened again
// when it comes back. If it cannot connect, it is tried again later and later (spread at random, so a deploy does not
// bring every screen back at the same moment); after a few failures in a row the screens ask on their own every few
// seconds, slowly, until the stream is back. A conversation on screen opens the stream with ?open=1, which keeps the
// person marked as looking at it, so a message there simply appears with no notification.
import { useSyncExternalStore } from 'react'

export type LiveEvent = { t: 'ready' } | { t: 'list' } | { t: 'exports' } | { t: 'thread' | 'typing' | 'read'; id: string }
/**
 * off: nobody needs it, or the tab is hidden. connecting: opening (screens already have what they showed). up: it is
 * open. down: it failed several times in a row, and screens ask for news on their own, slowly.
 */
export type LiveState = 'off' | 'connecting' | 'up' | 'down'

export const STREAM = '/api/chat/stream'
/** How often a conversation, and the chats list, ask on their own while the stream is down. */
export const SLOW_CHAT_MS = 10_000
export const SLOW_LIST_MS = 30_000
/** Failures in a row before the screens start asking on their own. */
export const FAILS = 3
/** The longest wait before trying the stream again. */
const MAX_WAIT_MS = 60_000

const heard = new Set<(e: LiveEvent) => void>()
const watching = new Set<() => void>()
let users = 0
let looking = 0
let state: LiveState = 'off'
let es: EventSource | undefined
let failures = 0
let timer: ReturnType<typeof setTimeout> | undefined
let doc: Document | undefined

function set(next: LiveState) {
  if (state === next) return
  state = next
  for (const f of [...watching]) f()
}

function shut() {
  clearTimeout(timer)
  timer = undefined
  const e = es
  es = undefined
  e?.close()
}

function connect() {
  shut()
  if (!users || document.visibilityState === 'hidden') return
  if (typeof EventSource === 'undefined') return set('down')
  const e = new EventSource(`${STREAM}${looking ? '?open=1' : ''}`)
  es = e
  if (state !== 'down') set('connecting')
  e.onmessage = (m: MessageEvent) => {
    let ev: LiveEvent
    try {
      ev = JSON.parse(String(m.data)) as LiveEvent
    } catch {
      return
    }
    if (ev.t === 'ready') {
      failures = 0
      set('up')
    }
    for (const f of [...heard]) f(ev)
  }
  // A stream that ends (the server lets each go after a few minutes, or is restarting) or never opens. The browser
  // would try again by itself, but gives up for good on a refusal: it is closed, and tried again from here.
  e.onerror = () => {
    if (es !== e) return
    shut()
    failures++
    if (failures >= FAILS) set('down')
    else if (state === 'up') set('connecting')
    const wait = 1000 * 2 ** Math.min(failures - 1, 10)
    timer = setTimeout(connect, Math.min(MAX_WAIT_MS, wait / 2 + Math.random() * wait))
  }
}

function seen() {
  if (document.visibilityState === 'hidden') {
    shut()
    if (state === 'up') set('connecting')
  } else if (!es) connect()
}

/** The tab needs the stream (while signed in, on any page that shows chat data). Answers how to let it go. */
export function startLive(): () => void {
  if (!users++) {
    doc = document
    doc.addEventListener('visibilitychange', seen)
    connect()
  }
  let held = true
  return () => {
    if (!held) return
    held = false
    if (--users) return
    doc?.removeEventListener('visibilitychange', seen)
    shut()
    failures = 0
    set('off')
  }
}

/** A conversation is on screen: the stream is opened again saying so. Answers how to say it was put away. */
export function liveLooking(): () => void {
  if (!looking++ && es) connect()
  let held = true
  return () => {
    if (!held) return
    held = false
    if (!--looking && es) connect()
  }
}

/** Calls `f` with each event the stream brings. Answers how to stop. */
export function onLive(f: (e: LiveEvent) => void): () => void {
  heard.add(f)
  return () => void heard.delete(f)
}

export const liveState = (): LiveState => state

const watch = (f: () => void) => {
  watching.add(f)
  return () => void watching.delete(f)
}
/** The stream's state, drawn again when it changes. */
export const useLiveState = (): LiveState => useSyncExternalStore(watch, liveState, liveState)

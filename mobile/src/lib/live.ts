// The app's live connection to Chat (src/web/live.ts on the server): one stream for the whole app, shared by
// whatever shows chat data. It says only which chat changed; each screen then asks for what it shows. On "ready"
// (a stream that has just opened) everything is asked for again, so nothing said in between is missed.
//
// The same rules as the web client's (web/src/lib/live.ts), on a phone: the stream is closed while the app is in
// the background, so nothing is held open there, and opened again when it comes back. If it cannot connect, it is
// tried again later and later, spread at random; after a few failures in a row the screens ask on their own every
// few seconds until it is back. A conversation on screen opens the stream with ?open=1, which keeps the person
// marked as looking at it, so a message there simply appears with no notification.
import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { fetch as streamFetch } from 'expo/fetch'
import { headers } from './api'
import { API } from './config'
import { readEvents, type LiveEvent } from './sse'

export type { LiveEvent }

export type LiveState = 'off' | 'connecting' | 'up' | 'down'

/** How often a conversation, and the list of chats, ask on their own while the stream is down. */
export const SLOW_CHAT_MS = 10_000
export const SLOW_LIST_MS = 30_000
/** Failures in a row before the screens start asking on their own. */
export const FAILS = 3
const MAX_WAIT_MS = 60_000
/** A stream that ends sooner than this after opening did not really open: it is tried again with a wait, not at once. */
const TOO_SOON_MS = 5_000

const heard = new Set<(e: LiveEvent) => void>()
const watching = new Set<() => void>()
let users = 0
let looking = 0
let state: LiveState = 'off'
let open: AbortController | undefined
let failures = 0
let timer: ReturnType<typeof setTimeout> | undefined
let sub: { remove(): void } | undefined

function set(next: LiveState) {
  if (state === next) return
  state = next
  for (const f of [...watching]) f()
}

function shut() {
  clearTimeout(timer)
  timer = undefined
  const o = open
  open = undefined
  o?.abort()
}

function failed(mine: AbortController) {
  if (open !== mine) return
  shut()
  failures++
  if (failures >= FAILS) set('down')
  else if (state === 'up') set('connecting')
  const wait = 1000 * 2 ** Math.min(failures - 1, 10)
  timer = setTimeout(connect, Math.min(MAX_WAIT_MS, wait / 2 + Math.random() * wait))
}

function connect() {
  shut()
  if (!users || AppState.currentState !== 'active') return
  const mine = new AbortController()
  open = mine
  if (state !== 'down') set('connecting')
  void (async () => {
    try {
      const r = await streamFetch(`${API}/api/chat/stream${looking ? '?open=1' : ''}`, { headers: headers({ accept: 'text/event-stream' }), signal: mine.signal })
      if (!r.ok || !r.body) return failed(mine)
      const opened = Date.now()
      const reader = r.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const { events, rest } = readEvents(buffer)
        buffer = rest
        for (const ev of events) {
          if (ev.t === 'ready') {
            failures = 0
            set('up')
          }
          for (const f of [...heard]) f(ev)
        }
      }
      // The server lets each stream go after a few minutes: it is opened again at once, as a browser would. One
      // that ended almost as it began is a failure, or a server that keeps closing would be asked without pause.
      if (open !== mine) return
      if (Date.now() - opened < TOO_SOON_MS) return failed(mine)
      open = undefined
      connect()
    } catch {
      failed(mine)
    }
  })()
}

function seen(now: string) {
  if (now !== 'active') {
    shut()
    if (state === 'up') set('connecting')
  } else if (!open) connect()
}

/** The app needs the stream (while signed in, on any screen that shows chat data). Answers how to let it go. */
export function startLive(): () => void {
  if (!users++) {
    sub = AppState.addEventListener('change', seen)
    connect()
  }
  let held = true
  return () => {
    if (!held) return
    held = false
    if (--users) return
    sub?.remove()
    sub = undefined
    shut()
    failures = 0
    set('off')
  }
}

/** A conversation is on screen: the stream is opened again saying so. Answers how to say it was put away. */
export function liveLooking(): () => void {
  if (!looking++ && open) connect()
  let held = true
  return () => {
    if (!held) return
    held = false
    if (!--looking && open) connect()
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

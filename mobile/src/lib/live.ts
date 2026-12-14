// The app's live news: which conversation changed. With everything on the phone there is no stream to open; the
// engine says what changed (emitLive) and every screen that shows chat data hears it, the same events the server's
// stream carried: a chat changed, Impulse is typing, the list changed, an export is ready. "ready" is said to each
// new listener, so a screen asks for what it shows as soon as it opens.
import { useSyncExternalStore } from 'react'
import type { LiveEvent } from './sse'

export type { LiveEvent }

export type LiveState = 'off' | 'connecting' | 'up' | 'down'

/** Kept for the screens written for a stream: with nothing on a network, the state is always up and they never poll. */
export const SLOW_CHAT_MS = 10_000
export const SLOW_LIST_MS = 30_000
export const FAILS = 3

const heard = new Set<(e: LiveEvent) => void>()
let users = 0

/** The engine's news, to every screen listening. */
export function emitLive(e: LiveEvent) {
  for (const f of [...heard]) f(e)
}

/** A screen needs the news. Answers how to let it go. */
export function startLive(): () => void {
  users++
  let held = true
  return () => {
    if (!held) return
    held = false
    users--
  }
}

/** A conversation is on screen. Nothing to tell anyone with no server; kept so the screens read the same. */
export function liveLooking(): () => void {
  return () => undefined
}

/** Calls `f` with each event. A new listener hears "ready" at once. Answers how to stop. */
export function onLive(f: (e: LiveEvent) => void): () => void {
  heard.add(f)
  queueMicrotask(() => heard.has(f) && f({ t: 'ready' } as LiveEvent))
  return () => void heard.delete(f)
}

export const liveState = (): LiveState => (users ? 'up' : 'off')
const watch = () => () => undefined
export const useLiveState = (): LiveState => useSyncExternalStore(watch, () => 'up' as LiveState, () => 'up' as LiveState)

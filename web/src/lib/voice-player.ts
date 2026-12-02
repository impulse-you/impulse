// One player for every voice note in the app, as WhatsApp has: a note keeps playing after its chat is closed,
// and a slim bar (components/chat/mini-player.tsx) shows it on whatever screen is open. Each note's bubble is
// a view of this player. When a note ends, the voice note straight after it in its chat plays next: each open
// chat tells the player its order (`setOrder`), and that order is kept after the chat closes.
import { useSyncExternalStore } from 'react'

/** Only one sound plays at a time: starting one stops the one before. */
let playingEl: HTMLAudioElement | undefined
export function claimSound(a: HTMLAudioElement | undefined): void {
  if (playingEl && playingEl !== a) playingEl.pause()
  playingEl = a
}

export interface Note {
  /** The message's id, and the chat it is in (`impulse` or a group's id). */
  id: string
  thread: string
  src: string
  /** Who it is from, as the bar names them. */
  from: string
  seconds?: number
}

export interface PlayerState {
  note?: Note
  playing: boolean
  at: number
  len: number
  rate: number
  /** Notes that have been listened to here, so their mark turns blue. */
  heard: ReadonlySet<string>
  /** The current note could not be played on this device. */
  failed?: boolean
}

let state: PlayerState = { playing: false, at: 0, len: 0, rate: 1, heard: new Set() }
const listeners = new Set<() => void>()
const set = (change: Partial<PlayerState>) => {
  state = { ...state, ...change }
  for (const l of listeners) l()
}
const orders = new Map<string, Note[]>()

let el: HTMLAudioElement | undefined
function audio(): HTMLAudioElement {
  if (el) return el
  el = new Audio()
  el.preload = 'auto'
  el.addEventListener('timeupdate', () => set({ at: el!.currentTime }))
  const len = () => Number.isFinite(el!.duration) && el!.duration > 0 && set({ len: el!.duration })
  el.addEventListener('loadedmetadata', len)
  el.addEventListener('durationchange', len)
  el.addEventListener('play', () => set({ playing: true }))
  el.addEventListener('pause', () => set({ playing: false }))
  el.addEventListener('ended', () => {
    const done = state.note
    set({ playing: false, at: 0, ...(done ? { heard: new Set([...state.heard, done.id]) } : {}) })
    // The voice note straight after it in its chat, if there is one, as WhatsApp plays them in a row.
    const next = done ? nextAfter(done) : undefined
    if (next) window.setTimeout(() => play(next), 250)
    else set({ note: undefined })
  })
  el.addEventListener('error', () => set({ playing: false, failed: true }))
  return el
}

/** The note that follows `n` directly in its chat, when that is a voice note too. */
export function nextAfter(n: Note): Note | undefined {
  const list = orders.get(n.thread) ?? []
  const at = list.findIndex((x) => x.id === n.id)
  return at >= 0 ? list[at + 1] : undefined
}

/** An open chat tells the player the order of its messages: each voice note, or undefined for anything else. */
export function setOrder(thread: string, items: Array<Note | undefined>): void {
  // Notes next to each other play on; anything else between them ends the run (a gap with no sound).
  orders.set(thread, items.map((n, i) => n ?? { id: `gap:${i}`, thread, src: '', from: '' }))
}

export function play(n: Note): void {
  if (!n.src) return void set({ note: undefined })
  const a = audio()
  claimSound(a)
  if (state.note?.id !== n.id) {
    a.src = n.src
    set({ note: n, at: 0, len: n.seconds ?? 0, failed: false })
  }
  a.playbackRate = state.rate
  void a.play().catch(() => set({ playing: false }))
}
export function pause(): void {
  el?.pause()
}
export function toggle(n: Note): void {
  if (state.note?.id === n.id && state.playing) pause()
  else play(n)
}
/** Moves the note being shown to a point (0 to 1); a note not yet started is made the current one first. */
export function seek(n: Note, fraction: number): void {
  const a = audio()
  if (state.note?.id !== n.id) {
    claimSound(a)
    a.pause()
    a.src = n.src
    set({ note: n, at: 0, len: n.seconds ?? 0, playing: false, failed: false })
  }
  const len = state.len || n.seconds || 0
  if (!len) return
  a.currentTime = Math.max(0, Math.min(len, fraction * len))
  set({ at: a.currentTime })
}
export function nextRate(): void {
  const rate = state.rate === 1 ? 1.5 : state.rate === 1.5 ? 2 : 1
  if (el) el.playbackRate = rate
  set({ rate })
}
/** ✕ on the bar: stops and forgets the note. */
export function stop(): void {
  el?.pause()
  set({ note: undefined, playing: false, at: 0 })
}

export function useVoicePlayer(): PlayerState {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => state,
    () => state,
  )
}

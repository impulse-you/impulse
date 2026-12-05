// React's hooks, run without React. An effect needs a page to run in and no DOM library is installed, so a hook in
// web/src/lib could not otherwise be reached by a test at all. This is just enough of useState, useRef, useEffect,
// useCallback and useSyncExternalStore for such a hook to be mounted, drawn again and taken down: the logic under
// test is the hook's own (its listeners, what it calls and when), never this file's. tests/helpers/browser.ts makes
// `react` and `@tanstack/react-router` mean this file, for web/src only.

interface Slot {
  value?: unknown
  deps?: readonly unknown[]
  cleanup?: (() => void) | void
  set?: (next: unknown) => void
}
interface Mounted {
  slots: Slot[]
  at: number
  effects: Array<() => void>
  draw: () => void
  drawing: boolean
  stale: boolean
  gone: boolean
  /** A store's change waiting to be drawn. */
  queued?: boolean
}
let now: Mounted | undefined

function slot(): Slot {
  if (!now) throw new Error('a hook was called outside mount()')
  return (now.slots[now.at++] ??= {})
}
const changed = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) => !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]))
function redraw(m: Mounted): void {
  if (m.gone) return
  if (m.drawing) m.stale = true
  else m.draw()
}

export function useRef<T>(initial: T): { current: T } {
  const s = slot()
  return (s.value ??= { current: initial }) as { current: T }
}

export function useState<T>(initial: T | (() => T)): [T, (next: T | ((was: T) => T)) => void] {
  const s = slot()
  const m = now!
  if (!s.set) {
    s.value = typeof initial === 'function' ? (initial as () => T)() : initial
    s.set = (next) => {
      const v = typeof next === 'function' ? (next as (was: T) => T)(s.value as T) : next
      if (Object.is(v, s.value)) return
      s.value = v
      redraw(m)
    }
  }
  return [s.value as T, s.set as (next: T | ((was: T) => T)) => void]
}

/** Run after the draw, as React runs it; the one before is cleaned up first, and all of them on unmount. */
export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
  const s = slot()
  if (s.deps && !changed(s.deps, deps)) return
  s.deps = deps
  now!.effects.push(() => {
    if (typeof s.cleanup === 'function') s.cleanup()
    s.cleanup = effect()
  })
}

export function useCallback<T>(f: T, deps: readonly unknown[]): T {
  const s = slot()
  if (!s.deps || changed(s.deps, deps)) (s.value = f), (s.deps = deps)
  return s.value as T
}

export function useSyncExternalStore<T>(subscribe: (changed: () => void) => () => void, get: () => T, _server?: () => T): T {
  const value = get()
  // React's own rule, which the stores in web/src/lib are written to keep: the same value while nothing has changed.
  if (!Object.is(get(), value)) throw new Error('getSnapshot must return the same value while nothing has changed')
  const m = now!
  // As React does, a change is drawn a moment later, not inside the store's own call: a store that tells its
  // listeners from a Set would otherwise meet the listener this draw subscribes afresh, and call it, for ever.
  useEffect(() => subscribe(() => later(m)), [subscribe])
  return value
}
function later(m: Mounted): void {
  if (m.queued) return
  m.queued = true
  queueMicrotask(() => {
    m.queued = false
    redraw(m)
  })
}

export interface Hook<T> {
  /** What the hook answered the last time it was drawn. */
  readonly result: T
  /** How many times it has been drawn. */
  readonly draws: number
  /** Draws it again, as a parent passing new values would. */
  redraw(): void
  unmount(): void
}
/** Mounts a hook as a component using it would: draws it, runs its effects, and draws again when its state changes. */
export function mount<T>(hook: () => T): Hook<T> {
  let result!: T
  let draws = 0
  const m: Mounted = { slots: [], at: 0, effects: [], draw, drawing: false, stale: false, gone: false }
  function draw(): void {
    m.drawing = true
    try {
      let turns = 0
      do {
        if (++turns > 25) throw new Error('the hook keeps drawing itself again')
        m.stale = false
        m.at = 0
        m.effects = []
        const outer = now
        now = m
        try {
          result = hook()
        } finally {
          now = outer
        }
        draws++
        for (const e of m.effects) e()
      } while (m.stale)
    } finally {
      m.drawing = false
    }
  }
  draw()
  return {
    get result() {
      return result
    },
    get draws() {
      return draws
    },
    redraw: draw,
    unmount() {
      m.gone = true
      for (const s of m.slots) if (typeof s.cleanup === 'function') s.cleanup()
    },
  }
}

// ---- @tanstack/react-router: the one thing web/src/lib takes from it ----------------------------------------------

let router: unknown
/** The router `useRouter()` answers with. */
export const setRouter = (r: unknown): void => void (router = r)
export const useRouter = (): unknown => router

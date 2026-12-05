// Hand-made stand-ins for the few browser things web/src/lib reads, so its logic can be tested by Node: no DOM
// library is installed, and none is wanted. Each is the smallest thing that answers what the code under test asks
// of it: a window and an element are Node's own EventTarget with a handful of properties, an event is Node's own
// Event with the fields a phone would put on it. Nothing here decides anything a test asserts.
//
// Importing this file also lets Node load the modules of web/src that Vite would otherwise have to build: the `@/`
// alias, and `react` and `@tanstack/react-router`, which become tests/helpers/hooks.ts (hooks run without React).
// A test imports the module under test with `await import(...)` after this file, since the redirect has to be in
// place before the module is resolved.
import { registerHooks } from 'node:module'
import type { TestContext } from 'node:test'

const src = new URL('../../web/src/', import.meta.url).href
const hooks = new URL('./hooks.ts', import.meta.url).href
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(src)) {
      if (specifier === 'react' || specifier === '@tanstack/react-router') return next(hooks, context)
      if (specifier.startsWith('@/')) return next(`${src}${specifier.slice(2)}.ts`, context)
    }
    return next(specifier, context)
  },
})

/**
 * Imports a module of web/src/lib by a computed path. For the modules that use the `@/` alias, which only web's own
 * tsconfig knows: a literal import would pull them into the root type check (`tsc --noEmit`), where `@/` cannot be
 * resolved. `tsc -p web` checks them; here their exports are untyped.
 */
export const lib = (name: string): Promise<any> => import(new URL(`../../web/src/lib/${name}.ts`, import.meta.url).href)

/** Puts globals in place (`window`, `navigator`, …). Returns how to put back what was there: `t.after(put({...}))`. */
export function put(globals: Record<string, unknown>): () => void {
  const undo: Array<() => void> = []
  for (const [name, value] of Object.entries(globals)) {
    const was = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true, enumerable: true })
    undo.push(() => {
      if (was) Object.defineProperty(globalThis, name, was)
      else delete (globalThis as Record<string, unknown>)[name]
    })
  }
  return () => undo.reverse().forEach((u) => u())
}

/** A window: an EventTarget with the page's timers (Node's own, so a test's clock moves them) and what is given. */
export function win<T extends object>(more?: T): Window & T {
  const w = Object.assign(new EventTarget(), {
    innerWidth: 393,
    innerHeight: 852,
    setTimeout: (f: () => void, ms?: number) => setTimeout(f, ms),
    clearTimeout: (id?: NodeJS.Timeout) => clearTimeout(id),
  })
  return Object.assign(w, more) as unknown as Window & T
}

/** `matchMedia`, answering from `matches` by query (anything not listed does not match); the map can be changed later. */
export function media(matches: Record<string, boolean>): (query: string) => MediaQueryList {
  const made = new Map<string, EventTarget>()
  return (query) => {
    let m = made.get(query)
    if (!m) {
      m = new EventTarget()
      Object.defineProperty(m, 'matches', { get: () => !!matches[query] })
      made.set(query, m)
    }
    return m as MediaQueryList
  }
}

/** `localStorage`: its keys are its own properties, as a browser's are (`Object.keys(localStorage)` lists them). */
export function storage(seed: Record<string, string> = {}): Storage {
  const s: Record<string, string> = { ...seed }
  const has = (k: string) => Object.prototype.propertyIsEnumerable.call(s, k)
  const hidden = {
    getItem: (k: string) => (has(k) ? s[k]! : null),
    setItem: (k: string, v: string) => void (s[k] = String(v)),
    removeItem: (k: string) => void (has(k) && delete s[k]),
    clear: () => Object.keys(s).forEach((k) => delete s[k]),
  }
  for (const [name, value] of Object.entries(hidden)) Object.defineProperty(s, name, { value, enumerable: false })
  return s as unknown as Storage
}

/** A storage that refuses everything, as a browser set to keep nothing does. */
export const noStorage = (): Storage =>
  new Proxy({} as Storage, {
    get: () => () => {
      throw new Error('storage is off')
    },
    ownKeys: () => {
      throw new Error('storage is off')
    },
  })

/**
 * An element: an EventTarget with a style, attributes and children. `closest` and `matches` know a tag name,
 * `[attr]` and `[attr=value]`, in a comma list; `querySelector` knows a direct child by attribute. Anything else
 * asked of it throws, so a test never passes on a question this cannot answer.
 */
export class El extends EventTarget {
  [more: string]: unknown
  tagName: string
  style: Record<string, string> & { setProperty(k: string, v: string): void }
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  children: El[] = []
  parentElement: El | null = null
  constructor(tag = 'div', attrs: Record<string, string> = {}) {
    super()
    this.tagName = tag.toUpperCase()
    const style = Object.create({
      setProperty(this: Record<string, string>, k: string, v: string) {
        this[k] = v
      },
    }) as El['style']
    this.style = style
    for (const [k, v] of Object.entries(attrs)) this.setAttribute(k, v)
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v)
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c: string) => c.toUpperCase())] = v
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k)
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
  }
  append(...kids: El[]): void {
    for (const k of kids) {
      k.remove()
      k.parentElement = this
      this.children.push(k)
    }
  }
  insertBefore(kid: El, before: El): El {
    kid.remove()
    kid.parentElement = this
    this.children.splice(this.children.indexOf(before), 0, kid)
    return kid
  }
  remove(): void {
    const p = this.parentElement
    if (p) p.children.splice(p.children.indexOf(this), 1)
    this.parentElement = null
  }
  matches(selector: string): boolean {
    return selector.split(',').some((one) => {
      const s = one.trim()
      const attr = /^\[([\w-]+)(?:=([\w-]+))?\]$/.exec(s)
      if (attr) return attr[2] === undefined ? this.attrs.has(attr[1]!) : this.attrs.get(attr[1]!) === attr[2]
      if (/^[a-z]+$/.test(s)) return this.tagName.toLowerCase() === s
      throw new Error(`a selector this stand-in does not know: ${s}`)
    })
  }
  closest(selector: string): El | null {
    for (let e: El | null = this; e; e = e.parentElement) if (e.matches(selector)) return e
    return null
  }
  querySelector(selector: string): El | null {
    const m = /^:scope > (\[[\w-]+\])$/.exec(selector)
    if (!m) throw new Error(`a selector this stand-in does not know: ${selector}`)
    return this.children.find((c) => c.matches(m[1]!)) ?? null
  }
}
/** The element as the code under test types it. */
export const as = <T = HTMLElement>(e: unknown): T => e as T

/** An event with the fields given (a touch's `touches`, a click's `detail`, a `target` inside the listener's element). */
export function ev<T extends Event = Event>(type: string, fields: Record<string, unknown> = {}, cancelable = true): T {
  const e = new Event(type, { cancelable, bubbles: true })
  for (const [k, value] of Object.entries(fields)) Object.defineProperty(e, k, { value, configurable: true })
  return e as T
}
/** A finger on the glass. */
export const finger = (x: number, y: number, more: Record<string, number> = {}) => ({ clientX: x, clientY: y, ...more })
/** A touch event with the fingers now down (`touches`) and, for a lift, the one that left (`changedTouches`). */
export const touch = (type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', touches: Array<ReturnType<typeof finger>>, more: Record<string, unknown> = {}): TouchEvent =>
  ev<TouchEvent>(type, { touches, changedTouches: touches, ...more })

/**
 * One clock for the page's timers, `Date` and `performance.now()`, moved only by `tick`. Starts at `start`
 * (milliseconds since 1970); `performance.now()` starts at 1000, as a page that has been open a second.
 */
export function clock(t: TestContext, start = Date.UTC(2026, 11, 5, 10, 0)): { tick(ms: number): void } {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: start })
  let at = 1000
  t.mock.method(performance, 'now', () => at)
  return {
    tick(ms) {
      at += ms
      t.mock.timers.tick(ms)
    },
  }
}

/** Lets every promise already under way finish (the page's `await`s), without moving the clock. */
export const settle = async (turns = 3): Promise<void> => {
  for (let i = 0; i < turns; i++) await new Promise<void>((r) => setImmediate(r))
}

/**
 * EventSource, as lib/live.ts uses it: every one made is kept in `made`, newest last. `say` delivers a message as the
 * server's stream would, `fail` an error (a refusal, or the stream ending).
 */
export class FakeEventSource {
  static made: FakeEventSource[] = []
  static get last(): FakeEventSource | undefined {
    return FakeEventSource.made.at(-1)
  }
  /** The ones not closed. */
  static get open(): FakeEventSource[] {
    return FakeEventSource.made.filter((e) => !e.closed)
  }
  closed = false
  onmessage: ((m: { data: string }) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.made.push(this)
  }
  close() {
    this.closed = true
  }
  say(e: unknown) {
    this.onmessage?.({ data: typeof e === 'string' ? e : JSON.stringify(e) })
  }
  fail() {
    this.onerror?.(new Event('error'))
  }
}

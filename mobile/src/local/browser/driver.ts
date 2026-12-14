// The browser Impulse works in, as the step loop and search see it: open an address, run a script in the page and get
// its answer, wait for the page. One web view does the work (BrowserWindow.tsx), shown over the chat while a task uses
// it, never hidden; it registers itself here. One task uses it at a time (claim).
import { wait } from '../work/background'
import { SETTLE, wrapForWebView } from './scripts'

export interface Surface {
  /** Runs injected script text in the page. */
  inject(js: string): void
  load(url: string): void
}

type Waiter = { resolve: (v: unknown) => void; reject: (e: Error) => void }
let surface: Surface | undefined
let current = 'about:blank'
let n = 0
const waiting = new Map<string, Waiter>()
const loads = new Set<() => void>()
const watchers = new Set<() => void>()

/** What the window shows: nothing, a small live view over the chat, or the page full screen. */
export type View = { mode: 'off' } | { mode: 'mini' | 'full'; title: string; taskId: string; takenOver?: boolean }
let view: View = { mode: 'off' }
export const browserView = () => view
export function setView(v: View) {
  view = v
  for (const f of [...watchers]) f()
}
export function watchView(f: () => void) {
  watchers.add(f)
  return () => void watchers.delete(f)
}

/** BrowserWindow says it is mounted (or gone). */
export function attach(s: Surface | undefined) {
  surface = s
  if (!s) for (const [, w] of waiting) w.reject(new Error('The browser was closed.'))
}

/** BrowserWindow passes on every message from the page. */
export function onPageMessage(data: string) {
  let m: { impulse?: string; ok?: unknown; error?: string }
  try {
    m = JSON.parse(data)
  } catch {
    return
  }
  if (!m.impulse) return
  const w = waiting.get(m.impulse)
  if (!w) return
  waiting.delete(m.impulse)
  if (m.error) w.reject(new Error(m.error))
  else w.resolve(m.ok)
}

/** BrowserWindow says a page finished loading, at this address. */
export function onLoaded(url: string) {
  current = url
  for (const f of [...loads]) f()
}

export const currentUrl = () => current

/** Waits until the browser window is on screen, for a few seconds at most. */
async function ready(): Promise<Surface> {
  for (let i = 0; i < 50 && !surface; i++) await wait(100)
  if (!surface) throw new Error('The browser could not be opened.')
  return surface
}

/** Runs a script in the page and answers its value. Gives up after `ms` (a page that navigated away never answers). */
export async function run<T>(script: string, ms = 15_000): Promise<T> {
  const s = await ready()
  const id = `r${++n}`
  const answer = new Promise<T>((resolve, reject) => waiting.set(id, { resolve: resolve as (v: unknown) => void, reject }))
  s.inject(wrapForWebView(id, script))
  const timeout = wait(ms).then(() => {
    if (!waiting.has(id)) return undefined as T
    waiting.delete(id)
    throw new Error('The page did not answer.')
  })
  return Promise.race([answer, timeout])
}

/** Opens an address and waits for it to load (and settle). */
export async function open(url: string): Promise<void> {
  const s = await ready()
  const loaded = new Promise<void>((resolve) => {
    const f = () => {
      loads.delete(f)
      resolve()
    }
    loads.add(f)
  })
  s.load(url)
  await Promise.race([loaded, wait(20_000)])
  await settle()
}

/** Waits for the page to load and stop changing. A page that navigates during the wait is waited for again. */
export async function settle(): Promise<void> {
  await wait(300)
  for (let i = 0; i < 3; i++) {
    try {
      await run(SETTLE, 8000)
      return
    } catch {
      await wait(800)
    }
  }
}

let owner: string | undefined
/**
 * Takes the browser for a task and shows it over the chat. Tasks run one at a time, so the newest takes it; a task
 * that was waiting for the person goes back to its own page (it keeps the address) when it is taken up again.
 */
export function claim(taskId: string, title: string): boolean {
  owner = taskId
  if (view.mode === 'off' || view.taskId !== taskId) setView({ mode: 'mini', title, taskId })
  return true
}

/** Lets the browser go when a task ends; the window closes unless the person is watching or has taken over. */
export function release(taskId: string) {
  if (owner !== taskId) return
  owner = undefined
  if (view.mode === 'mini' && view.taskId === taskId) setView({ mode: 'off' })
}

/** True while the person has the page in their own hands: the task waits for them to hand it back. */
export const takenOver = () => view.mode !== 'off' && !!view.takenOver

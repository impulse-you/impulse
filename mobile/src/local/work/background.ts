// Keeping work going when the person leaves Impulse, as far as each phone allows. The native module (modules/
// impulse-background) does what JavaScript cannot:
// - Android: a foreground service with an ongoing notification ("Impulse is working on ...") keeps the app's process,
//   its web view and its model running with the phone locked.
// - iPhone (iOS 26 and later): a continued processing task the person's request started keeps the app running after
//   they leave it, with the system's own progress view; iOS may slow it and asks them whether to continue on long runs.
// Expo Go cannot load native modules, so there work goes on while Impulse is open and pauses when it is not.
//
// Waits go through the module too: React Native's own timers stop firing in the background on Android.
import { requireOptionalNativeModule } from 'expo'

interface Native {
  start(title: string, text: string): Promise<boolean>
  update(text: string, done: number, total: number): Promise<void>
  stop(): Promise<void>
  sleep(ms: number): Promise<void>
  forgetBrowser?(): Promise<void>
  addListener?(event: 'expired', f: () => void): { remove(): void }
}

const native = (): Native | null => requireOptionalNativeModule<Native>('ImpulseBackground')

/** True when this build can keep work going in the background. */
export const canWorkInBackground = () => !!native()

let running = false

/** Work has started: keep the app going. Safe to call again with a new title. */
export async function startBackground(title: string): Promise<void> {
  const n = native()
  if (!n) return
  running = await n.start('Impulse is working', title).catch(() => false)
}

export async function progressBackground(text: string, done: number, total: number): Promise<void> {
  if (running) await native()?.update(text, done, total).catch(() => undefined)
}

export async function stopBackground(): Promise<void> {
  if (!running) return
  running = false
  await native()?.stop().catch(() => undefined)
}

/** Tells `f` when the phone takes the background time back (iOS ends the task): the work must pause. */
export function onExpired(f: () => void): () => void {
  const sub = native()?.addListener?.('expired', f)
  return () => sub?.remove()
}

/** Waits `ms`, in the background too where the module is there. */
export function wait(ms: number): Promise<void> {
  const n = native()
  if (n) return n.sleep(ms)
  return new Promise((r) => setTimeout(r, ms))
}

/** Every site's cookies and stored data in the browser Impulse works in, forgotten (erasing everything). Expo Go's
 * browser belongs to Expo Go, which keeps it. */
export async function forgetBrowser(): Promise<void> {
  await native()?.forgetBrowser?.()
}

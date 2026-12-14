// Whether the model is ready, for the setup screen: one store the screen draws from. The app opens on the setup
// screen until the model can answer: on a phone, once its file is downloaded and checked; with a developer's model,
// at once. Once ready, what was left from last time is taken up (start.ts resume).
import { useSyncExternalStore } from 'react'
import { download, ready as fileReady } from './model/download'
import { engine, phoneChoice, theModel } from './model'
import type { ModelFile } from './model/pick'
import { ready as dbReady, resume } from './start'

export type SetupState =
  | { at: 'checking' }
  | { at: 'ready'; name: string }
  | { at: 'none' }
  | { at: 'cannot'; why: 'memory' | 'space' }
  | { at: 'download'; model: ModelFile }
  | { at: 'downloading'; model: ModelFile; done: number; total: number }
  | { at: 'failed'; model: ModelFile; message: string }

let state: SetupState = { at: 'checking' }
const watching = new Set<() => void>()
function set(next: SetupState) {
  state = next
  for (const f of [...watching]) f()
}

let checking: Promise<void> | undefined
/** Works out where the model stands. Safe to call again (after the app comes back, after a download). */
export function check(): Promise<void> {
  checking ??= (async () => {
    try {
      await dbReady()
      const where = engine()
      if (where === 'none') return set({ at: 'none' })
      if (where === 'phone') {
        const choice = await phoneChoice()
        if (!('model' in choice)) return set({ at: 'cannot', why: choice.why })
        if (!(await fileReady(choice.model))) return set({ at: 'download', model: choice.model })
      }
      const m = await theModel()
      if (!m) return set({ at: 'none' })
      set({ at: 'ready', name: m.name })
      resume()
    } finally {
      checking = undefined
    }
  })()
  return checking
}

let stopper: AbortController | undefined
/** Downloads the model chosen for this phone, saying how far it has got. */
export async function startDownload(): Promise<void> {
  const s = state
  if (s.at !== 'download' && s.at !== 'failed') return
  const model = s.model
  stopper = new AbortController()
  set({ at: 'downloading', model, done: 0, total: model.bytes })
  try {
    await download(model, (p) => set({ at: 'downloading', model, done: p.done, total: p.total }), stopper.signal)
    await check()
  } catch (e) {
    set({ at: 'failed', model, message: e instanceof Error ? e.message : 'The download stopped.' })
  }
}

/** Pauses a download (the person tapped Pause, or left). It goes on from there next time. */
export function pauseDownload() {
  stopper?.abort()
  const s = state
  if (s.at === 'downloading') set({ at: 'download', model: s.model })
}

const watch = (f: () => void) => {
  watching.add(f)
  return () => void watching.delete(f)
}
export const useSetup = (): SetupState => useSyncExternalStore(watch, () => state, () => state)

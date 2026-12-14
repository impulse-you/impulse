// Which model answers, as one rule with nothing of the phone in it, so it is tested without one.
//
// - A development build or Expo Go given a model address (EXPO_PUBLIC_DEV_MODEL_URL) asks the model a developer runs
//   on their computer (`npm run model`). Expo Go cannot load the runtime that runs a model on the phone, so this is
//   how everything but the model itself is tried there.
// - A release build always runs the model on the phone. `dev` is false there, so a stray address cannot reach it.
// - Anything else (Expo Go with no address, a browser) has no model, and the setup screen says why.
import file from './file.json'

export type Engine = 'phone' | 'computer' | 'none'
export type ModelFile = (typeof file.models)[number]

/** The smallest model there is: what a phone needs room for at the least. */
export const smallest = (): ModelFile => [...file.models].sort((a, b) => a.bytes - b.bytes)[0]!

/** Room kept free on the phone beside the model, so the phone itself never runs out of space. */
export const SPARE_BYTES = 1_000_000_000

/**
 * The largest model this phone can hold and run: the better one where its memory allows, the smaller one otherwise.
 * `kept` is the file already on the phone, which stays the choice while it is still one the phone can run, so a
 * phone never downloads a second time. Undefined, with why, when the phone can run none.
 */
export function modelFor(o: { memory: number | null; freeDisk: number; kept?: string | undefined }): { model: ModelFile } | { why: 'memory' | 'space' } {
  const fits = file.models.filter((m) => o.memory === null || o.memory >= m.minMemory)
  const kept = fits.find((m) => m.id === o.kept)
  if (kept) return { model: kept }
  if (!fits.length) return { why: 'memory' }
  const room = fits.find((m) => o.freeDisk >= m.bytes + SPARE_BYTES)
  return room ? { model: room } : { why: 'space' }
}

export function engineFor(o: { os: string; expoGo: boolean; dev: boolean; devUrl?: string | undefined }): Engine {
  if (o.dev && o.devUrl) return 'computer'
  if (o.expoGo || (o.os !== 'ios' && o.os !== 'android')) return 'none'
  return 'phone'
}

// Every call Impulse makes to another service goes through here, so none can hang for ever. A provider that takes
// the connection and never answers would otherwise hold a worker, a webhook or a reply for as long as the socket
// stays open: a hung call must cost a few seconds, then fail like any other error (which the job queue retries).
// Imports only Node's own timers (not the global ones a test may replace), so adapters and storage can load it freely.
import { clearTimeout, setTimeout } from 'node:timers'

/** A service called over the network, for its default timeout and the error that names it. */
export type Provider =
  | 'whatsapp' | 'telegram' | 'linq' | 'twilio' | 'resend' | 'media' | 'r2' | 'google' | 'kms' | 'speech' | 'tts'
  | 'images' | 'openai' | 'oauth' | 'turnstile' | 'railway' | 'maps' | 'web' | 'anthropic' | 'capacity' | 'fcm'

/** How long each provider gets, in milliseconds. Tests shorten them; anything not named gets DEFAULT_MS. */
export const TIMEOUT_MS: Partial<Record<Provider, number>> = {}
const DEFAULTS: Record<Provider, number> = {
  // A message, a reaction or a lookup on a messaging API answers in well under a second.
  whatsapp: 15_000, telegram: 15_000, linq: 15_000, twilio: 15_000, resend: 15_000,
  // A file or a voice note from a provider, or one put into or read from storage, can be tens of megabytes.
  media: 60_000, r2: 60_000,
  google: 20_000, kms: 10_000, fcm: 15_000, oauth: 15_000, turnstile: 10_000, railway: 15_000, maps: 10_000, web: 15_000, capacity: 15_000,
  // Putting a long voice note into words or making one, or drawing a picture, takes the model a while.
  speech: 120_000, tts: 120_000, images: 180_000, openai: 30_000,
  // A model's answer can run to thousands of words; the SDK retries a failed call itself.
  anthropic: 5 * 60_000,
}
export const timeoutOf = (p: Provider) => TIMEOUT_MS[p] ?? DEFAULTS[p]

export interface TimedInit extends RequestInit {
  /** This call's own limit, instead of the provider's. */
  timeoutMs?: number
  /** Time only until the answer starts (its headers): for a body that is streamed on, as a video is played. */
  headersOnly?: boolean
}

function timedOut(provider: Provider, ms: number) {
  return Object.assign(new Error(`${provider}: no answer after ${Math.round(ms / 1000)} s (timed out)`), { name: 'TimeoutError' })
}

/**
 * `fetch`, with a timeout. The caller's own signal still stops it. A fetch that ignores being stopped (a stand-in,
 * or a library's own) is given up on all the same: the caller gets the error when the time is up.
 */
export async function fetchWith(provider: Provider, input: string | URL | Request, init: TimedInit = {}, impl?: typeof fetch): Promise<Response> {
  const { timeoutMs, headersOnly, ...rest } = init
  const ms = timeoutMs ?? timeoutOf(provider)
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(timedOut(provider, ms)), ms)
  const signal = rest.signal ? AbortSignal.any([rest.signal, stop.signal]) : stop.signal
  // Read at call time, not load time: tests replace the global fetch after this module has loaded.
  const f = impl ?? globalThis.fetch
  try {
    const answer = f(input, { ...rest, signal })
    return await new Promise<Response>((resolve, reject) => {
      const quit = () => reject(signal.reason)
      if (signal.aborted) return quit()
      signal.addEventListener('abort', quit, { once: true })
      answer.then(resolve, reject).finally(() => signal.removeEventListener('abort', quit))
    })
  } finally {
    // A streamed body is left to run once it has started; any other keeps the timer, which also bounds reading it.
    if (headersOnly) clearTimeout(timer)
    else timer.unref?.()
  }
}

/** A fetch that gives up after its provider's time; a call may set its own with `timeoutMs`. */
export type TimedFetch = (input: string | URL | Request, init?: TimedInit) => Promise<Response>

/** A `fetch` with the provider's timeout, for an adapter that takes a fetch (a test's stand-in, or the real one). */
export function timed(provider: Provider, impl?: typeof fetch): TimedFetch {
  return (input, init) => fetchWith(provider, input, init ?? {}, impl)
}

/** Runs a call that is not a plain fetch (a library's own) within the provider's time, handing it the signal to obey. */
export async function within<T>(provider: Provider, run: (signal: AbortSignal) => Promise<T>, timeoutMs?: number): Promise<T> {
  const ms = timeoutMs ?? timeoutOf(provider)
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(timedOut(provider, ms)), ms)
  try {
    return await new Promise<T>((resolve, reject) => {
      stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true })
      run(stop.signal).then(resolve, reject)
    })
  } finally {
    clearTimeout(timer)
  }
}

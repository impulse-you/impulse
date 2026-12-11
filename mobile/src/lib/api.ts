// The app's calls to Impulse's server. Every call names the app and, once signed in, carries the session as a
// bearer token (the server reads it in the one place it reads a browser's cookie). Errors carry the server's own
// words, which are written to be shown. A call the server answers with "not signed in" signs the app out, so a
// session ended elsewhere (deleted account, signed out everywhere) never leaves a screen that cannot load.
import { API, BUILD } from './config'

export class ApiError extends Error {
  status: number
  data: Record<string, unknown>
  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.data = data
  }
}

let token: string | undefined
let device: string | undefined
let onSignedOut: (() => void) | undefined

/** The session every later call carries, or none. */
export const setToken = (t: string | undefined) => void (token = t)
export const currentToken = () => token
/** The device id the sign-in calls carry (lib/device.ts). */
export const setDevice = (d: string | undefined) => void (device = d)
/** What to do when the server no longer knows this session. */
export const whenSignedOut = (f: () => void) => void (onSignedOut = f)

/** The headers of every call: who is asking, and as whom. */
export function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'x-impulse-app': `android/${BUILD}`,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(device ? { 'x-impulse-device': device } : {}),
    ...extra,
  }
}

/** Why a call did not reach the server at all, in words a person can act on. */
export const OFFLINE = 'Impulse could not be reached. Check your connection and try again.'

export interface Asked { method?: string; headers?: Record<string, string>; signal?: AbortSignal }

/** One call: GET with no body, POST with one. Answers the server's JSON, or throws what it said. */
export async function api<T = Record<string, unknown>>(path: string, body?: unknown, o: Asked = {}): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${API}/api${path}`, {
      method: o.method ?? (body === undefined ? 'GET' : 'POST'),
      headers: headers({ ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...o.headers }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(o.signal ? { signal: o.signal } : {}),
    })
  } catch (e) {
    if ((e as { name?: string }).name === 'AbortError') throw e
    throw new ApiError(OFFLINE, 0)
  }
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
  if (!r.ok) {
    if (r.status === 401 && token) onSignedOut?.()
    throw new ApiError(String(data.error ?? 'Something went wrong.'), r.status, data)
  }
  return data as T
}

/** The words to show for a failure. */
export const reason = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.')

// The app's calls for its data. Everything Impulse knows lives on this phone, so a call is answered by the local
// route table (local/routes.ts) by its path, in the shape the screens were written for. Errors carry words written to
// be shown.
import { handle } from '@/local/routes'
import { ready } from '@/local/start'

export class ApiError extends Error {
  status: number
  data: Record<string, unknown>
  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.data = data
  }
}

/** Why a call could not be answered at all, in words a person can act on. */
export const OFFLINE = 'Impulse could not read what it keeps on this phone. Please close the app and open it again.'

export interface Asked { method?: string; headers?: Record<string, string>; signal?: AbortSignal }

/** One call: GET with no body, POST with one. Answers the data, or throws what went wrong. */
export async function api<T = Record<string, unknown>>(path: string, body?: unknown, o: Asked = {}): Promise<T> {
  const r = await call(path, body, o)
  return r.data as T
}

/** One call with its status and version, for a screen that asks "has this changed?" (the chat). */
export async function call(path: string, body?: unknown, o: Asked = {}): Promise<{ status: number; etag?: string | undefined; data: unknown }> {
  await ready()
  const method = o.method ?? (body === undefined ? 'GET' : 'POST')
  const r = await handle(method, path, body, o.headers?.['if-none-match'])
  if (r.status >= 400) {
    const data = (r.body ?? {}) as Record<string, unknown>
    throw new ApiError(String(data.error ?? 'Something went wrong.'), r.status, data)
  }
  return { status: r.status, etag: r.etag, data: r.body }
}

/** The words to show for a failure. */
export const reason = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.')

// Keeps a test run off the internet. Import it first in any test that could reach a provider: every fetch
// to this machine goes through as usual, storage (R2) is answered from memory, a host a test has put a
// stand-in on is answered by that stand-in, and anything else is refused and written down, so a test can
// check that nothing tried to leave. The .env holds real keys; without this a slip would use them.
const real = globalThis.fetch.bind(globalThis)

type StandIn = (req: Request) => Response | Promise<Response>

const standIns = new Map<string, StandIn>()
/** Requests that would have left this machine, as "METHOD host" (never the path: a Telegram path holds the bot token). */
export const blocked: string[] = []
/** What tests put in storage, by key (the path after the bucket). */
export const stored = new Map<string, { data: Uint8Array; type: string }>()
/** Every request answered by a stand-in or by storage, in order. */
export const seen: Request[] = []

/** Answers requests to `host` with `f` until the returned function is called. */
export function standIn(host: string, f: StandIn): () => void {
  standIns.set(host, f)
  return () => {
    if (standIns.get(host) === f) standIns.delete(host)
  }
}

/** Storage answers this status to every write from now on (403: a refusal aws4fetch does not retry). */
export const storage = { refuse: 0 }

const LOCAL = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const req = new Request(input, init)
  const url = new URL(req.url)
  if (LOCAL.has(url.hostname)) return real(input as RequestInfo, init)
  if (url.hostname.endsWith('.r2.cloudflarestorage.com')) {
    seen.push(req.clone())
    // /<bucket>/<key...>
    const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'))
    if (req.method === 'PUT') {
      if (storage.refuse) return new Response('refused', { status: storage.refuse })
      stored.set(key, { data: new Uint8Array(await req.arrayBuffer()), type: req.headers.get('content-type') ?? '' })
      return new Response('', { status: 200 })
    }
    const got = stored.get(key)
    if (!got) return new Response('', { status: 404 })
    return new Response(req.method === 'HEAD' ? null : (got.data as BodyInit), { status: 200, headers: { 'content-type': got.type, 'content-length': String(got.data.length) } })
  }
  const f = standIns.get(url.hostname)
  if (f) {
    seen.push(req.clone())
    return f(req)
  }
  blocked.push(`${req.method} ${url.hostname}`)
  throw new TypeError(`offline: ${url.hostname} is not reachable from tests`)
}) as typeof fetch

// Storage needs an account and keys to sign with; any will do, since nothing reaches it.
for (const [k, v] of [['R2_ACCOUNT_ID', 'test-account'], ['R2_ACCESS_KEY_ID', 'test-key'], ['R2_SECRET_ACCESS_KEY', 'test-secret']] as const) {
  if (!process.env[k] || process.env[k] === 'REPLACE_ME') process.env[k] = v
}

/** A JSON answer, as a provider gives one. */
export const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

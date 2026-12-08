// Storage (R2) for tests, kept in this process's memory. Test files run side by side, and on the shared
// development bucket they wrote, read and deleted the same keys (a map tile has one key for everybody), so one
// file could delete what another had just stored. Each round trip to it also took most of a second, which made
// the map and page tests minutes long. Here each process has a bucket of its own that answers at once.
//
// It answers at the network, not in src/storage/r2.ts, so the app's own code still signs each request, builds
// its address and reads the list answer as it does with R2. It answers what the app asks of R2: a put with the
// type and metadata, a get, a head, a delete and a list by prefix. Of ranges it answers only a closed one inside the
// file (bytes=a-b), as the zip reader asks (src/import/run.ts): any other is what R2's own answer is checked for, so
// that test sends its requests to the real bucket (`realR2`).
// tests/helpers/offline.ts and acct-standins.ts keep their own storage; they are installed after this one, so
// they answer first, as before. The real bucket is still checked on its own by npm run test:live.
const testRun = !!process.env.NODE_TEST_CONTEXT || /\.test\.[cm]?[jt]s$/.test(process.argv[1] ?? '')

/** While on, this process's storage requests go to the real R2 development bucket: for a test of what R2 answers. */
export const realR2 = { on: false }

/** What tests stored, by bucket and key ("impulse-dev/tiles/3/1/1.png"). */
export const objects = new Map<string, { data: Uint8Array; type: string; meta: Record<string, string>; at?: Date }>()

async function answer(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const path = url.pathname.slice(1).split('/').map(decodeURIComponent).join('/')
  const bucket = path.split('/')[0]!
  if (path === bucket || path === `${bucket}/`) {
    if (req.method !== 'GET' || url.searchParams.get('list-type') !== '2') throw new Error(`memory-r2: ${req.method} ${url.search} on a bucket is not something the app asks`)
    const prefix = `${bucket}/${url.searchParams.get('prefix') ?? ''}`
    const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(bucket.length + 1)).sort()
    const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><KeyCount>${keys.length}</KeyCount>${keys.map((k) => `<Contents><Key>${xml(k)}</Key><LastModified>${(objects.get(`${bucket}/${k}`)!.at ?? new Date(0)).toISOString()}</LastModified></Contents>`).join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`, { status: 200, headers: { 'content-type': 'application/xml' } })
  }
  const range = req.headers.get('range')
  const closed = range?.match(/^bytes=(\d+)-(\d+)$/)
  if (range && (req.method !== 'GET' || !closed)) throw new Error('memory-r2 does not answer this Range: a test of what R2 sends for one turns realR2.on for it')
  if (req.method === 'PUT') {
    const data = new Uint8Array(await req.arrayBuffer())
    const said = req.headers.get('content-length')
    // R2 refuses a body that is not the size the request said, and keeps nothing.
    if (said !== null && Number(said) !== data.length) return new Response('IncompleteBody', { status: 400 })
    const meta: Record<string, string> = {}
    req.headers.forEach((v, k) => { if (k.startsWith('x-amz-meta-')) meta[k.slice(11)] = v })
    objects.set(path, { data, type: req.headers.get('content-type') ?? 'application/octet-stream', meta, at: new Date() })
    return new Response(null, { status: 200 })
  }
  if (req.method === 'DELETE') {
    objects.delete(path)
    return new Response(null, { status: 204 })
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new Error(`memory-r2: ${req.method} is not something the app asks`)
  const o = objects.get(path)
  if (!o) return new Response(req.method === 'HEAD' ? null : 'NoSuchKey', { status: 404 })
  if (closed) {
    const [from, to] = [Number(closed[1]), Math.min(Number(closed[2]), o.data.length - 1)]
    if (from > to) throw new Error('memory-r2 does not answer a Range past the end: a test of that turns realR2.on')
    return new Response(o.data.slice(from, to + 1) as BodyInit, { status: 206, headers: { 'content-type': o.type, 'content-range': `bytes ${from}-${to}/${o.data.length}` } })
  }
  const headers: Record<string, string> = { 'content-type': o.type, 'content-length': String(o.data.length) }
  for (const [k, v] of Object.entries(o.meta)) headers[`x-amz-meta-${k}`] = v
  return new Response(req.method === 'HEAD' ? null : (o.data.slice() as BodyInit), { status: 200, headers })
}

if (testRun) {
  // The app signs each request before sending it, so it needs keys to sign with; any will do here. A test
  // that turns realR2 on needs the real ones in .env.
  for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
    if (!process.env[k] || process.env[k] === 'REPLACE_ME') process.env[k] = 'test'
  }
  const next = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = input instanceof Request ? input.url : String(input)
    if (realR2.on || !/^https:\/\/[^/]+\.r2\.cloudflarestorage\.com\//.test(href)) return next(input, init)
    return answer(input instanceof Request && !init ? input : new Request(input, init))
  }) as typeof fetch
}

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { publicWsEndpoint, resolveCdp, TRAFFIC_TOKEN_HEADER } from './cdp.ts'

const HOST = '9222-abc123.e2b.app'

test('the reported localhost URL is re-rooted on the public host', () => {
  assert.equal(
    publicWsEndpoint('ws://localhost:9222/devtools/browser/1f2e', HOST),
    'wss://9222-abc123.e2b.app/devtools/browser/1f2e',
  )
  assert.throws(() => publicWsEndpoint('not a url', HOST))
  assert.throws(() => publicWsEndpoint('ws://localhost:9222/other', HOST))
})

test('resolveCdp sends the traffic token and returns it for the websocket', async () => {
  const seen: Array<Record<string, string>> = []
  const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push(init?.headers as Record<string, string>)
    return Response.json({ webSocketDebuggerUrl: 'ws://localhost:9222/devtools/browser/xyz' })
  }) as typeof fetch
  const cdp = await resolveCdp(HOST, 'tok', { fetch: fake })
  assert.equal(cdp.wsEndpoint, `wss://${HOST}/devtools/browser/xyz`)
  assert.deepEqual(cdp.headers, { [TRAFFIC_TOKEN_HEADER]: 'tok' })
  assert.deepEqual(seen[0], { [TRAFFIC_TOKEN_HEADER]: 'tok' })
})

test('resolveCdp retries while Chrome is starting, and gives up at once on 403', async () => {
  let calls = 0
  const slow = (async () => {
    calls++
    return calls < 3 ? new Response('', { status: 502 }) : Response.json({ webSocketDebuggerUrl: 'ws://x/devtools/browser/a' })
  }) as typeof fetch
  await resolveCdp(HOST, undefined, { fetch: slow })
  assert.equal(calls, 3)

  let denied = 0
  const forbidden = (async () => {
    denied++
    return new Response('', { status: 403 })
  }) as typeof fetch
  await assert.rejects(resolveCdp(HOST, 'bad', { fetch: forbidden }), /403/)
  assert.equal(denied, 1)
})

test('resolveCdp gives up when its time is up, however long each try would take', { timeout: 10_000 }, async () => {
  // DevTools never answers, and each try would wait the full ten seconds for it. Sixty such tries were ten
  // minutes of a task saying nothing.
  const hanging = ((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_, no) => init!.signal!.addEventListener('abort', () => no(init!.signal!.reason)))) as typeof fetch
  let t0 = Date.now()
  await assert.rejects(resolveCdp(HOST, 'tok', { fetch: hanging, withinMs: 400 }), /not reachable/)
  assert.ok(Date.now() - t0 < 1500, `gave up after ${Date.now() - t0} ms`)
  // Chrome answers at once, but never with an address: tried again and again, until the time is up.
  let calls = 0
  const starting = (async () => (calls++, new Response('', { status: 502 }))) as typeof fetch
  t0 = Date.now()
  await assert.rejects(resolveCdp(HOST, 'tok', { fetch: starting, withinMs: 800 }), /502/)
  assert.ok(Date.now() - t0 < 2000 && calls >= 2, `${calls} tries in ${Date.now() - t0} ms`)
  assert.equal((await import('./cdp.ts') as { CDP_WAIT_MS?: number }).CDP_WAIT_MS, 90_000, 'a minute and a half at most, by default')
})

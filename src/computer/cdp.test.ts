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

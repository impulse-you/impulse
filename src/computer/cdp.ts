// Chrome's DevTools endpoint inside a sandbox, reached through E2B's edge.
//
// Chrome reports its WebSocket URL as it sees itself (ws://localhost:9222/…),
// which is useless from outside. The path is what matters: it is re-rooted on
// the sandbox's public host, and the traffic token rides along as a header.

export const TRAFFIC_TOKEN_HEADER = 'e2b-traffic-access-token'

export interface CdpEndpoint {
  /** wss://9222-<sandbox>.<domain>/devtools/browser/<id> */
  wsEndpoint: string
  /** Headers every request to the sandbox must carry. */
  headers: Record<string, string>
}

export function trafficHeaders(token: string | undefined): Record<string, string> {
  return token ? { [TRAFFIC_TOKEN_HEADER]: token } : {}
}

/** Re-roots the URL Chrome reported onto the sandbox's public host. */
export function publicWsEndpoint(reported: string, host: string): string {
  let path: string
  try {
    const u = new URL(reported)
    path = u.pathname + u.search
  } catch {
    throw new Error(`Chrome reported an unusable DevTools URL: ${JSON.stringify(reported)}`)
  }
  if (!path.startsWith('/devtools/')) throw new Error(`unexpected DevTools path ${JSON.stringify(path)}`)
  return `wss://${host}${path}`
}

/** How long to wait for Chrome's DevTools by default, all tries together. */
export const CDP_WAIT_MS = 90_000

/**
 * Asks Chrome for its browser endpoint and returns it as reachable from here. It keeps asking while Chrome is
 * starting, for `withinMs` in all: a count of tries was no bound, since each one may wait `timeoutMs` for an
 * answer, and sixty of them kept a task silent for ten minutes.
 */
export async function resolveCdp(
  host: string,
  token: string | undefined,
  opts: { fetch?: typeof fetch; timeoutMs?: number; withinMs?: number } = {},
): Promise<CdpEndpoint> {
  const doFetch = opts.fetch ?? fetch
  const headers = trafficHeaders(token)
  const until = Date.now() + (opts.withinMs ?? CDP_WAIT_MS)
  let last: unknown
  for (;;) {
    try {
      const res = await doFetch(`https://${host}/json/version`, {
        headers,
        // No try waits past the deadline.
        signal: AbortSignal.timeout(Math.max(1, Math.min(opts.timeoutMs ?? 10_000, until - Date.now()))),
      })
      if (res.ok) {
        const body = (await res.json()) as { webSocketDebuggerUrl?: string }
        if (!body.webSocketDebuggerUrl) throw new Error('no webSocketDebuggerUrl in /json/version')
        return { wsEndpoint: publicWsEndpoint(body.webSocketDebuggerUrl, host), headers }
      }
      last = new Error(`DevTools answered ${res.status}`)
      // 401/403 will not fix themselves: the token is wrong or missing.
      if (res.status === 401 || res.status === 403) break
    } catch (err) {
      last = err
    }
    if (until - Date.now() <= 250) break
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Chrome DevTools at ${host} is not reachable: ${last instanceof Error ? last.message : String(last)}`)
}

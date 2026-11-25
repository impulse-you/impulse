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

/** Asks Chrome for its browser endpoint and returns it as reachable from here. */
export async function resolveCdp(
  host: string,
  token: string | undefined,
  opts: { fetch?: typeof fetch; timeoutMs?: number; attempts?: number } = {},
): Promise<CdpEndpoint> {
  const doFetch = opts.fetch ?? fetch
  const headers = trafficHeaders(token)
  const attempts = opts.attempts ?? 20
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await doFetch(`https://${host}/json/version`, {
        headers,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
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
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Chrome DevTools at ${host} is not reachable: ${last instanceof Error ? last.message : String(last)}`)
}

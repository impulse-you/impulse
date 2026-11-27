// How long a page really took on the person's own device. When a page is slow to show its content, one
// small report goes to the server's log saying where the time went (the page itself, each call it made,
// the connection), so a slow load can be explained instead of guessed at. Nothing personal is in it: paths
// have their secret parts removed, and fast loads send nothing.
const SLOW_MS = 2500
let sent = false

const plain = (path: string) => path.replace(/^\/(s|c|p|invite)\/[^/]+/, '/$1/…').slice(0, 60)

/** Call once the page's real content is on screen. Only the first page of a visit is measured. */
export function contentShown() {
  if (sent || typeof performance === 'undefined' || !navigator.sendBeacon) return
  sent = true
  const shown = Math.round(performance.now())
  if (shown < SLOW_MS) return
  // After the page has settled, so the report itself delays nothing.
  setTimeout(() => {
    try {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
      const calls = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .filter((r) => r.startTime < shown + 500)
        .map((r) => ({ url: new URL(r.name), r }))
        .filter(({ url }) => url.origin === location.origin)
        .map(({ url, r }) => ({ path: plain(url.pathname), start: Math.round(r.startTime), ms: Math.round(r.duration), cached: r.transferSize === 0 && r.decodedBodySize > 0 }))
        .filter((c) => c.ms >= 300 || c.path.startsWith('/api/'))
        .slice(0, 20)
      const conn = (navigator as { connection?: { effectiveType?: string; rtt?: number } }).connection
      const report = {
        path: plain(location.pathname),
        shown,
        ttfb: nav ? Math.round(nav.responseStart) : undefined,
        html: nav ? Math.round(nav.responseEnd) : undefined,
        ready: nav ? Math.round(nav.domContentLoadedEventEnd) : undefined,
        redirects: nav?.redirectCount,
        proto: nav?.nextHopProtocol,
        kind: nav?.type,
        net: conn ? `${conn.effectiveType ?? '?'}/${conn.rtt ?? '?'}` : undefined,
        hadData: !!(window as { __hadBoot?: boolean }).__hadBoot,
        calls,
      }
      navigator.sendBeacon('/api/rum', new Blob([JSON.stringify(report)], { type: 'application/json' }))
    } catch {
      // Measuring must never break the page.
    }
  }, 1500)
}

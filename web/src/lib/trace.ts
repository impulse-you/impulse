// For the owner only: what this phone reports while the keyboard opens and closes in Chat (the visible area's
// height and how far the phone panned the page, over time), sent to the server's log. It is how the keyboard
// handling is tuned for real phones, which cannot be watched from anywhere else. Nothing typed or shown in
// the conversation is part of it.
export function traceKeyboard(): () => void {
  const vv = window.visualViewport
  if (!vv) return () => {}
  const t0 = performance.now()
  let rows: Array<[number, string, number, number]> = []
  let timer: number | undefined
  let sent = 0
  const post = (b: Record<string, unknown>) =>
    void fetch('/api/chat/diag', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b), keepalive: true }).catch(() => {})
  // One line as soon as it starts, so a trace that never arrives can be told from one that never started.
  post({ start: true, inner: window.innerHeight, screen: screen.height, vv: Math.round(vv.height), standalone: matchMedia('(display-mode: standalone)').matches })
  const flush = () => {
    if (!rows.length || sent >= 30) return
    sent++
    post({ inner: window.innerHeight, screen: screen.height, standalone: matchMedia('(display-mode: standalone)').matches, rows })
    rows = []
  }
  // Each opening or closing of the keyboard goes as soon as it has settled (most take under a second).
  const note = (what: string) => () => {
    if (rows.length < 240) rows.push([Math.round(performance.now() - t0), what, Math.round(vv.height), Math.round(vv.offsetTop)])
    window.clearTimeout(timer)
    timer = window.setTimeout(flush, 900)
  }
  const on: Array<[EventTarget, string, () => void]> = [
    [vv, 'resize', note('r')],
    [vv, 'scroll', note('s')],
    [window, 'focusin', note('in')],
    [window, 'focusout', note('out')],
  ]
  on.forEach(([t, e, f]) => t.addEventListener(e, f))
  return () => {
    on.forEach(([t, e, f]) => t.removeEventListener(e, f))
    window.clearTimeout(timer)
    flush()
  }
}

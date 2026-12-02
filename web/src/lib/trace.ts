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
  const flush = () => {
    if (!rows.length || sent >= 6) return
    sent++
    const body = JSON.stringify({ inner: window.innerHeight, screen: screen.height, standalone: matchMedia('(display-mode: standalone)').matches, rows })
    rows = []
    void fetch('/api/chat/diag', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {})
  }
  const note = (what: string) => () => {
    if (rows.length < 240) rows.push([Math.round(performance.now() - t0), what, Math.round(vv.height), Math.round(vv.offsetTop)])
    window.clearTimeout(timer)
    timer = window.setTimeout(flush, 1500)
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

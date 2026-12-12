// How long a live call has run, for the call's screen and for the bar that returns to it.
import { useEffect, useState } from 'react'

/** The seconds a live call has run, ticking once a second while one is live. */
export function useCallSeconds(since: number | undefined, live: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [live])
  return live && since ? Math.max(0, Math.round((now - since) / 1000)) : 0
}

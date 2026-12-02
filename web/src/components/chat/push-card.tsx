// The card at the top of Chat until notifications are answered: WhatsApp shows the same yellow strip when they
// are off. Once on, the subscription is renewed quietly on each open.
import { useEffect, useState } from 'react'
import { BellOff, BellRing, X } from 'lucide-react'
import { howToAllow, pushState, subscribe, turnOn, worker, type PushState } from '@/lib/push'

const LATER = 'impulse:push-later'

export function PushCard() {
  const [state, setState] = useState<PushState>(() => pushState())
  const [later, setLater] = useState(() => {
    try {
      return Number(localStorage.getItem(LATER) ?? 0) > Date.now()
    } catch {
      return false
    }
  })
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void worker()
    if (state === 'granted') void subscribe().catch(() => {})
  }, [state])
  if (state === 'unsupported' || state === 'granted' || later) return null
  const hide = () => {
    try {
      localStorage.setItem(LATER, String(Date.now() + 3 * 86_400_000))
    } catch {
      /* shown again next time */
    }
    setLater(true)
  }
  return (
    <div className="sticky top-0 z-20 mx-2 mt-2 flex items-start gap-3 rounded-lg bg-[#fff8d6] p-3 text-[13.5px] text-[#3b3b2f] shadow-sm">
      {state === 'denied' ? <BellOff className="mt-0.5 size-5 shrink-0" aria-hidden /> : <BellRing className="mt-0.5 size-5 shrink-0" aria-hidden />}
      <div className="min-w-0 flex-1">
        {state === 'denied' ? (
          <>
            <div className="font-medium">Notifications are off</div>
            <div className="mt-0.5">{howToAllow()}</div>
          </>
        ) : (
          <>
            <div className="font-medium">Get a notification when Impulse writes</div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                setState(await turnOn().catch(() => pushState()))
                setBusy(false)
              }}
              className="mt-1.5 rounded-full bg-[var(--wa-green)] px-3.5 py-1.5 text-[13px] font-medium text-white disabled:opacity-60"
            >
              {busy ? 'Turning on…' : 'Turn on notifications'}
            </button>
          </>
        )}
      </div>
      <button type="button" onClick={hide} className="flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-black/5" aria-label="Not now">
        <X className="size-4" />
      </button>
    </div>
  )
}

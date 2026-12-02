// The card at the top of Chat until notifications are answered: WhatsApp shows the same yellow strip when they
// are off. Once on, the subscription is renewed quietly on each open.
import { useEffect, useState } from 'react'
import { BellOff, BellRing, X } from 'lucide-react'
import { howToAllow, pushState, subscribe, turnOn, worker, type PushState } from '@/lib/push'
import { canChat } from '@/lib/install'
import { Row, Section } from '@/components/ui/card'
import { Button } from '@/components/ui/button'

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
    <div className="z-10 flex items-center gap-3 border-b border-black/5 bg-[#fff8d6] px-3 py-2 text-[13.5px] text-[#3b3b2f]">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/70">{state === 'denied' ? <BellOff className="size-[18px]" aria-hidden /> : <BellRing className="size-[18px]" aria-hidden />}</span>
      <div className="min-w-0 flex-1">
        {state === 'denied' ? (
          <>
            <div className="font-medium">Notifications are off</div>
            <div className="mt-0.5">{howToAllow()}</div>
          </>
        ) : (
          <>
            <div className="font-medium leading-snug">Know when Impulse writes</div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                setState(await turnOn().catch(() => pushState()))
                setBusy(false)
              }}
              className="mt-0.5 text-[13px] font-semibold text-[var(--wa-green-dark)] underline-offset-2 hover:underline disabled:opacity-60"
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

/** The Notifications row in Settings, wherever Chat is offered: turn them on, or how to allow them after a no. */
export function NotificationsSection() {
  const [state, setState] = useState<PushState>(() => pushState())
  const [busy, setBusy] = useState(false)
  if (!canChat() || state === 'unsupported') return null
  return (
    <Section title="Notifications">
      <Row icon={<BellRing />} title="Chat notifications" detail={state === 'granted' ? 'On. You get a notification when Impulse writes and Chat is not open.' : state === 'denied' ? `Off. ${howToAllow()}` : 'Get a notification when Impulse writes and Chat is not open.'}>
        {state === 'default' ? (
          <Button size="sm" variant="outline" aria-busy={busy} onClick={async () => (setBusy(true), setState(await turnOn().catch(() => pushState())), setBusy(false))}>
            {busy ? 'Turning on…' : 'Turn on'}
          </Button>
        ) : null}
      </Row>
    </Section>
  )
}

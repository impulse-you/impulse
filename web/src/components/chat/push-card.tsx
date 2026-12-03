// The card at the top of Chat until notifications are answered: WhatsApp shows the same yellow strip when they
// are off. Once on, the subscription is renewed quietly on each open.
import { useEffect, useState } from 'react'
import { BellOff, BellRing, X } from 'lucide-react'
import { howToAllow, pushState, subscribe, turnOn, worker, type PushState } from '@/lib/push'
import { canChat } from '@/lib/install'
import { Row, Section } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'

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
    <div className="z-10 flex items-center gap-3 border-b border-[var(--chat-line)] bg-[#fff8d6] px-3 py-2 text-[13.5px] text-[#3b3b2f]">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--chat-surface)]/70">{state === 'denied' ? <BellOff className="size-[18px]" aria-hidden /> : <BellRing className="size-[18px]" aria-hidden />}</span>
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
              className="mt-0.5 text-[13px] font-semibold text-[var(--chat-green-dark)] underline-offset-2 hover:underline disabled:opacity-60"
            >
              {busy ? 'Turning on…' : 'Turn on notifications'}
            </button>
          </>
        )}
      </div>
      <button type="button" onClick={hide} className="flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-[var(--chat-press)]" aria-label="Not now">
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

const ASKED = 'impulse:push-asked'

/**
 * Asks once, on a device that can show notifications and has not answered, as WhatsApp asks when it is first
 * opened: Turn on (the phone then asks for real, which needs this tap) or Not now. After that the switch is in
 * Settings, with how to allow them if the phone was told no.
 */
export function PushAsk() {
  const [state, setState] = useState<PushState>(() => pushState())
  const [open, setOpen] = useState(() => {
    try {
      return pushState() === 'default' && !localStorage.getItem(ASKED)
    } catch {
      return false
    }
  })
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void worker()
    if (state === 'granted') void subscribe().catch(() => {})
  }, [state])
  const done = () => {
    try {
      localStorage.setItem(ASKED, '1')
    } catch {
      /* asked again next time */
    }
    setOpen(false)
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && done()}>
      <DialogContent title="Turn on notifications?" description="Know when Impulse writes, even when the app is closed. You can change this in Settings.">
        <div className="flex flex-col gap-2">
          <Button size="lg" className="w-full" aria-busy={busy} onClick={async () => (setBusy(true), setState(await turnOn().catch(() => pushState())), setBusy(false), done())}>
            {busy ? 'Turning on…' : 'Turn on'}
          </Button>
          <Button size="lg" variant="outline" className="w-full" onClick={done}>
            Not now
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

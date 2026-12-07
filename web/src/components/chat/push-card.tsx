// Notifications for Chat: the switch on Settings' General page, and the ask that appears in Chat until they are
// answered.
// Once on, the subscription is renewed quietly on each open.
import { useEffect, useState } from 'react'
import { BellOff, BellRing, X } from 'lucide-react'
import { howToAllow, pushState, PushStuck, subscribe, turnOn, worker, type PushState } from '@/lib/push'
import { canChat } from '@/lib/install'
import { Row } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'

const LATER = 'impulse:push-later'

/** Said when the browser never finished turning notifications on. */
const STUCK = "Your browser didn't finish turning notifications on. Try again, or install Impulse from Chrome, where they work."


/** Whether this device offers Chat's notifications: only where Chat is (lib/install.ts), in a browser that can show them. */
export const notificationsOffered = () => canChat() && pushState() !== 'unsupported'

/** Chat's notifications, on or off, with Turn on until they have been answered. Nothing where they are not offered. */
export function NotificationsRow() {
  const [state, setState] = useState<PushState>(() => pushState())
  const [busy, setBusy] = useState(false)
  // The browser left a step unfinished: said plainly, with the way that works, rather than "Turning on…" for ever.
  const [stuck, setStuck] = useState(false)
  if (!canChat() || state === 'unsupported') return null
  const on = async () => {
    setBusy(true)
    setStuck(false)
    setState(await turnOn().catch((e) => (e instanceof PushStuck && setStuck(true), pushState())))
    setBusy(false)
  }
  return (
    <Row icon={<BellRing />} title="Chat notifications" detail={stuck && state !== 'granted' ? STUCK : state === 'granted' ? 'On. You get a notification when Impulse writes and Chat is not open.' : state === 'denied' ? `Off. ${howToAllow()}` : 'Get a notification when Impulse writes and Chat is not open.'}>
      {state !== 'granted' && state !== 'denied' ? (
        <Button size="sm" variant="outline" aria-busy={busy} onClick={() => void on()}>
          {busy ? 'Turning on…' : stuck ? 'Try again' : 'Turn on'}
        </Button>
      ) : null}
    </Row>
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

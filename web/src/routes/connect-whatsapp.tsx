// Connect WhatsApp (R1.11): use the same Impulse on WhatsApp, even from a
// different WhatsApp number. Sign in (or sign up) first, then send the
// one-time code from that WhatsApp.
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { api } from '@/lib/api'
import { AuthShell, AuthSkeleton, signedOut, useMe } from '@/components/shell'
import { reason } from '@/components/ui/toast'
import { useTitle } from '@/lib/page'
import { Button } from '@/components/ui/button'
import { ErrorText, Spinner } from '@/components/ui/misc'

export function ConnectWhatsApp() {
  const me = useMe()
  const navigate = useNavigate()
  const [qr, setQr] = useState<{ link: string; image: string }>()
  const [busy, setBusy] = useState(false)
  const [otherNumber, setOtherNumber] = useState(false)
  const [error, setError] = useState<string>()
  useTitle('Connect WhatsApp')
  if (me.isLoading) return <AuthSkeleton />
  if (signedOut(me.error))
    return (
      <AuthShell title="Connect WhatsApp" subtitle="Use the same Impulse on WhatsApp. First, sign in with your Impulse account's number, or create an account.">
        <Button size="lg" className="w-full" onClick={() => void navigate({ to: '/signin', search: { next: '/connect/whatsapp' } })}>Sign in or sign up</Button>
      </AuthShell>
    )
  if (qr)
    return (
      <AuthShell title="Send the code from WhatsApp" subtitle="Open it on the phone with the WhatsApp you want to use (any number), and send the message that's typed for you.">
        <div className="flex flex-col items-center gap-5">
          <img src={qr.image} alt="QR code to connect WhatsApp" className="size-60 rounded-card border border-line bg-white p-3" />
          <a className="inline-flex min-h-10 items-center rounded-small px-2 text-small text-ink-soft underline underline-offset-4" href={qr.link}>Open WhatsApp on this device</a>
          {otherNumber ? <p className="text-center text-fine text-ink-faint">The code in the message works once, for 30 minutes.</p> : null}
        </div>
      </AuthShell>
    )
  return (
    <AuthShell title="Connect WhatsApp" subtitle={`Chat with your Impulse on WhatsApp too, from this number or another one. You'll get your Impulse WhatsApp number, which is separate from the Messages one.`}>
      <div className="space-y-3">
        <ErrorText>{error}</ErrorText>
        <Button
          size="lg"
          className="w-full"
          aria-busy={busy}
          onClick={async () => {
            if (busy) return
            setBusy(true)
            setError(undefined)
            try {
              const { link } = await api<{ link: string }>('/me/connect-channel', { channel: 'whatsapp', otherNumber })
              if (/Android|iPhone/i.test(navigator.userAgent)) window.location.href = link
              else {
                const QRCode = (await import('qrcode')).default
                setQr({ link, image: await QRCode.toDataURL(link, { margin: 1, width: 240 }) })
              }
            } catch (e) {
              setError(reason(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? <Spinner /> : null} Connect WhatsApp
        </Button>
        {/* Short enough for one line, centred, on a phone and a computer alike (the owner, 2026-12-05). */}
        <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2.5 text-center text-small text-ink-soft">
          <input type="checkbox" className="size-4 shrink-0 accent-ink" checked={otherNumber} onChange={(e) => setOtherNumber(e.target.checked)} />
          My WhatsApp is on another number
        </label>
      </div>
    </AuthShell>
  )
}

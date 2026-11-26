// "Let's get started" (R1.4): where will you use Impulse? One choice of
// iMessage, WhatsApp or Telegram. On a phone, Get started opens that app with
// "Hey Impulse!" typed; on a computer it shows a QR code to scan.
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import QRCode from 'qrcode'
import { Check, MessageCircle, Phone, Send } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { AuthShell } from '@/components/shell'
import { cn } from '@/lib/utils'

const CHOICES = [
  { id: 'imessage', label: 'iMessage', detail: 'Chat in Messages', icon: MessageCircle },
  { id: 'whatsapp', label: 'WhatsApp', detail: 'Chat on WhatsApp', icon: Phone },
  { id: 'telegram', label: 'Telegram', detail: 'Chat on Telegram', icon: Send },
] as const

const onPhone = () => window.matchMedia('(pointer: coarse)').matches && /Android|iPhone|iPad/i.test(navigator.userAgent)

export function GetStarted() {
  const [choice, setChoice] = useState<(typeof CHOICES)[number]['id']>(/iPhone|iPad|Mac/i.test(navigator.userAgent) ? 'imessage' : 'whatsapp')
  const [qr, setQr] = useState<{ link: string; image: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  async function go() {
    setBusy(true)
    setError(undefined)
    try {
      const { link } = await api<{ link: string }>('/me/channel', { channel: choice })
      if (onPhone()) window.location.href = link
      else setQr({ link, image: await QRCode.toDataURL(link, { margin: 1, width: 240, color: { dark: '#16171a', light: '#ffffff' } }) })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (qr) {
    return (
      <AuthShell title="Scan to start chatting" subtitle="Open your phone's camera and point it here. Your first message is already typed: just send it.">
        <div className="flex flex-col items-center gap-5">
          <img src={qr.image} alt="QR code to start chatting with Impulse" className="size-60 rounded-2xl border border-line bg-white p-3" />
          <a className="text-sm text-ink-soft underline underline-offset-4" href={qr.link}>
            Or open it on this computer
          </a>
          <Button asChild size="lg" variant="outline" className="w-full">
            <Link to="/settings">Go to your workspace</Link>
          </Button>
        </div>
      </AuthShell>
    )
  }
  return (
    <AuthShell title="Let's get started" subtitle="Where do you plan to use Impulse? You can add the others later.">
      <div className="space-y-3" role="radiogroup">
        {CHOICES.map((c) => (
          <button
            key={c.id}
            role="radio"
            aria-checked={choice === c.id}
            onClick={() => setChoice(c.id)}
            className={cn('flex w-full items-center gap-3 rounded-2xl border bg-white px-4 py-3.5 text-left transition-colors', choice === c.id ? 'border-ink ring-1 ring-ink' : 'border-line hover:border-ink/30')}
          >
            <c.icon className="size-5 text-ink-soft" />
            <span className="flex-1">
              <span className="block font-medium">{c.label}</span>
              <span className="block text-sm text-ink-soft">{c.detail}</span>
            </span>
            {choice === c.id ? <Check className="size-5" /> : null}
          </button>
        ))}
        <ErrorText>{error}</ErrorText>
        <Button size="lg" className="mt-2 w-full" onClick={() => void go()} disabled={busy}>
          {busy ? <Spinner /> : null} Get started
        </Button>
      </div>
    </AuthShell>
  )
}

// "Let's get started" (R1.4): where will you use Impulse? One choice of
// iMessage, WhatsApp or Telegram. On a phone, Get started opens that app with
// "Hey Impulse!" typed; on a computer it shows a QR code to scan.
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, MessageCircle, Phone, Send } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { AuthShell } from '@/components/shell'
import { cn } from '@/lib/utils'
import { reason } from '@/components/ui/toast'
import { useTitle } from '@/lib/page'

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
  useTitle('Get started')

  async function go() {
    setBusy(true)
    setError(undefined)
    try {
      const { link } = await api<{ link: string }>('/me/channel', { channel: choice })
      if (onPhone()) window.location.href = link
      else {
        // The QR drawing code is only fetched by people who need a QR code.
        const QRCode = (await import('qrcode')).default
        setQr({ link, image: await QRCode.toDataURL(link, { margin: 1, width: 240, color: { dark: '#16171a', light: '#ffffff' } }) })
      }
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }

  if (qr) {
    return (
      <AuthShell title="Scan to start chatting" subtitle="Open your phone's camera and point it here. Your first message is already typed: just send it.">
        <div className="flex flex-col items-center gap-5">
          <img src={qr.image} alt="QR code to start chatting with Impulse" className="size-60 rounded-2xl border border-line bg-white p-3" />
          <a className="inline-flex min-h-10 items-center rounded-lg px-2 text-sm text-ink-soft underline underline-offset-4" href={qr.link}>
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
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) void go()
        }}
      >
        {/* Real radio buttons under the cards: arrow keys move between them and a screen reader says "1 of 3". */}
        <fieldset className="space-y-3">
          <legend className="sr-only">Where do you plan to use Impulse?</legend>
          {CHOICES.map((c) => (
            <label
              key={c.id}
              className={cn(
                'flex w-full cursor-pointer items-center gap-3 rounded-2xl border bg-white px-4 py-3.5 text-left transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink',
                choice === c.id ? 'border-ink ring-1 ring-ink' : 'border-field hover:border-ink/60',
              )}
            >
              <input type="radio" name="channel" value={c.id} checked={choice === c.id} onChange={() => setChoice(c.id)} className="sr-only" />
              <c.icon className="size-5 text-ink-soft" aria-hidden />
              <span className="flex-1">
                <span className="block font-medium">{c.label}</span>
                <span className="block text-sm text-ink-soft">{c.detail}</span>
              </span>
              {choice === c.id ? <Check className="size-5" aria-hidden /> : null}
            </label>
          ))}
        </fieldset>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" size="lg" className="mt-2 w-full" aria-busy={busy}>
          {busy ? <Spinner /> : null} Get started
        </Button>
      </form>
    </AuthShell>
  )
}

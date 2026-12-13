// "Say hi to Impulse": the first message, sent from the app the person will use. Shown at the top of Settings
// until they have written to Impulse once. On a phone a button opens that app with "Hey Impulse!" typed; on a
// computer it shows a QR code to scan. (It used to be its own step that jumped straight into the chat app, so
// people never saw Settings and the connectors below.)
import { LIGHT } from '../../../shared/tokens.ts'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MessageCircle, Phone, Send } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { reason } from '@/components/ui/toast'

const CHOICES = [
  { id: 'whatsapp', label: 'WhatsApp', icon: Phone },
  { id: 'imessage', label: 'iMessage', icon: MessageCircle },
  { id: 'telegram', label: 'Telegram', icon: Send },
] as const

const onPhone = () => window.matchMedia('(pointer: coarse)').matches && /Android|iPhone|iPad/i.test(navigator.userAgent)

export function SayHi() {
  const [busy, setBusy] = useState<string>()
  const [qr, setQr] = useState<{ label: string; link: string; image: string }>()
  const [error, setError] = useState<string>()
  // Settings' own list of connectors (the same query): once Google is connected, the pointer to it is not needed.
  const connectors = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Array<{ id: string; connected: boolean }> }>('/connectors') })
  const google = connectors.data?.connectors.find((c) => c.id === 'google')?.connected
  async function open(choice: (typeof CHOICES)[number]) {
    setBusy(choice.id)
    setError(undefined)
    try {
      const { link } = await api<{ link: string }>('/me/channel', { channel: choice.id })
      if (onPhone()) window.location.href = link
      else {
        const QRCode = (await import('qrcode')).default
        setQr({ label: choice.label, link, image: await QRCode.toDataURL(link, { margin: 1, width: 220, color: { dark: LIGHT.ink, light: '#ffffff' } }) })
      }
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <section aria-labelledby="say-hi" className="space-y-4 rounded-card border border-line bg-surface p-5">
      <div>
        <h2 id="say-hi" className="font-serif text-heading">Say hi to Impulse</h2>
        <p className="mt-1 text-small leading-relaxed text-ink-soft">Send your first message on the app you'll use most. "Hey Impulse!" is already typed, so just send it. You can use the others too.</p>
      </div>
      {qr ? (
        <div className="flex flex-col items-center gap-3">
          <img src={qr.image} alt={`QR code to start chatting with Impulse on ${qr.label}`} className="size-52 rounded-card border border-line bg-white p-3" />
          <p className="text-small text-ink-soft">Point your phone's camera here.</p>
          <a className="text-small text-ink-soft underline underline-offset-4" href={qr.link}>Or open {qr.label} on this computer</a>
          <Button variant="ghost" size="sm" onClick={() => setQr(undefined)}>Choose another app</Button>
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-3">
          {CHOICES.map((c) => (
            <Button key={c.id} variant={c.id === 'whatsapp' ? 'default' : 'outline'} className="w-full" aria-busy={busy === c.id} onClick={() => !busy && void open(c)}>
              {busy === c.id ? <Spinner /> : <c.icon className="size-4" aria-hidden />} {c.label}
            </Button>
          ))}
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {google ? null : <p className="text-small text-ink-soft">Then connect Google under <a href="#connectors" className="inline-flex min-h-6 items-center underline underline-offset-4">Connectors</a>, so Impulse can look after your mail and calendar.</p>}
    </section>
  )
}

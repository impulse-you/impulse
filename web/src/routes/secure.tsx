// A secure link from Impulse (R5.2, R6.1): scoped to one request, works once,
// expires. Sign in first if needed, then save a login, card or personal
// info, or confirm a purchase with the card's security code.
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, ShieldCheck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { AuthShell, AuthSkeleton } from '@/components/shell'
import { reason } from '@/components/ui/toast'
import { useTitle } from '@/lib/page'
import { VaultForm } from '@/components/vault-forms'
import { runningAsApp } from '@/lib/install'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'

interface LinkInfo {
  purpose: 'login' | 'card' | 'personal' | 'travel' | 'insurance' | 'purchase_confirm' | 'connect_telegram'
  meta: { site?: string; for?: string; item?: string; seller?: string; total?: string }
}

export function Secure() {
  const { token } = useParams({ strict: false }) as { token: string }
  const navigate = useNavigate()
  const link = useQuery({ queryKey: ['link', token], queryFn: () => api<LinkInfo>(`/links/${token}`), retry: false })
  const [done, setDone] = useState(false)
  const [cvv, setCvv] = useState('')
  // Keeping the code with the card makes the next payment with it a yes in chat.
  const [keep, setKeep] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  useTitle('Secure link')
  const needsSignIn = link.error instanceof ApiError && link.error.status === 401
  useEffect(() => {
    if (needsSignIn) void navigate({ to: '/signin', search: { next: `/s/${token}` } })
  }, [needsSignIn, navigate, token])
  if (needsSignIn) return null
  if (link.isLoading) return <AuthSkeleton />
  if (link.isError) return <AuthShell title="This link has expired" subtitle={(link.error as Error).message} children={null} />
  if (done)
    return (
      // In the installed app the chat is one tap away, as WhatsApp brings you back to the conversation.
      <AuthShell title="Saved" subtitle={runningAsApp() ? 'Impulse will carry on in your chat.' : 'You can close this page. Impulse will carry on in your chat.'}>
        <div className="flex flex-col items-center gap-6">
          <CheckCircle2 className="size-10 text-good" aria-hidden />
          {runningAsApp() ? (
            <Button size="lg" className="w-full" onClick={() => void navigate({ to: '/chat' })}>
              Back to chat
            </Button>
          ) : null}
        </div>
      </AuthShell>
    )
  const info = link.data!
  const save = async (v: unknown) => {
    await api(`/links/${token}`, v)
    setDone(true)
  }
  if (info.purpose === 'purchase_confirm') {
    return (
      <AuthShell title="Confirm your purchase" subtitle="Impulse will place this order with your saved card once you confirm.">
        <div className="space-y-5">
          <dl className="rounded-2xl border border-line bg-surface p-4">
            <dt className="sr-only">Item</dt>
            <dd className="text-lg font-medium">{info.meta.item}</dd>
            <dt className="sr-only">Seller</dt>
            <dd className="text-ink-soft">{info.meta.seller}</dd>
            <dt className="sr-only">Total</dt>
            <dd className="mt-3 text-2xl">{info.meta.total}</dd>
          </dl>
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault()
              if (busy) return
              setBusy(true)
              setError(undefined)
              try {
                await save({ cvv, save: keep })
              } catch (err) {
                setError(reason(err))
              } finally {
                setBusy(false)
              }
            }}
          >
            <Field label="Card security code (CVV)" hint="Your bank may also text you a code. Send it to Impulse in chat.">
              <Input type="password" inputMode="numeric" maxLength={4} autoComplete="cc-csc" value={cvv} onChange={(e) => setCvv(e.target.value.replace(/\D/g, ''))} required />
            </Field>
            <label className="flex min-h-10 items-center gap-3 text-sm">
              <input type="checkbox" className="size-4 shrink-0 accent-ink" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              Save it in my vault, so next time I only say yes in chat
            </label>
            <ErrorText>{error}</ErrorText>
            <Button type="submit" size="lg" className="w-full" disabled={cvv.length < 3} aria-busy={busy}>
              {busy ? <Spinner /> : <ShieldCheck aria-hidden />} Approve and pay {info.meta.total}
            </Button>
            <p className="text-center text-xs text-ink-faint">You're responsible for purchases you approve. Nothing is charged until you approve.</p>
          </form>
        </div>
      </AuthShell>
    )
  }
  if (info.purpose === 'login' || info.purpose === 'card' || info.purpose === 'personal' || info.purpose === 'travel' || info.purpose === 'insurance') {
    const whose = info.meta.for ? `${info.meta.for}'s` : 'your'
    const title = info.purpose === 'login' ? `Save your ${info.meta.site ?? ''} login`.replace('  ', ' ') : info.purpose === 'card' ? 'Add a card' : info.purpose === 'travel' ? `Add ${whose} travel details` : info.purpose === 'insurance' ? `Add ${whose} health insurance` : info.meta.for ? `Add ${whose} details` : 'Add your address'
    return (
      <AuthShell title={title} subtitle="Only for this request. Impulse never sees what you type here.">
        {/* Personal info asked for the person themselves is an address: their name and date of birth are in their account. */}
        <VaultForm kind={info.purpose === 'personal' && !info.meta.for ? 'address' : info.purpose} {...(info.meta.site ? { site: info.meta.site } : {})} {...(info.meta.for ? { who: info.meta.for } : {})} onSave={save} />
      </AuthShell>
    )
  }
  return <AuthShell title="Nothing to do here" subtitle="This link has no form." children={null} />
}

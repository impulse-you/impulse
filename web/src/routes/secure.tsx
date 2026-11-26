// A secure link from Impulse (R5.2, R6.1): scoped to one request, works once,
// expires. Sign in first if needed, then save a login, card or personal
// info, or confirm a purchase with the card's security code.
import { useState } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, ShieldCheck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { AuthShell } from '@/components/shell'
import { VaultForm } from '@/components/vault-forms'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'

interface LinkInfo {
  purpose: 'login' | 'card' | 'personal' | 'purchase_confirm' | 'connect_telegram'
  meta: { site?: string; item?: string; seller?: string; total?: string }
}

export function Secure() {
  const { token } = useParams({ strict: false }) as { token: string }
  const navigate = useNavigate()
  const link = useQuery({ queryKey: ['link', token], queryFn: () => api<LinkInfo>(`/links/${token}`), retry: false })
  const [done, setDone] = useState(false)
  const [cvv, setCvv] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  if (link.error instanceof ApiError && link.error.status === 401) {
    navigate({ to: '/signin', search: { next: `/s/${token}` } })
    return null
  }
  if (link.isLoading) return null
  if (link.isError) return <AuthShell title="This link has expired" subtitle={(link.error as Error).message} children={null} />
  if (done)
    return (
      <AuthShell title="Saved" subtitle="You can close this page. Impulse will carry on in your chat.">
        <CheckCircle2 className="size-10 text-good" />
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
          <div className="rounded-2xl border border-line bg-white p-4">
            <div className="text-lg font-medium">{info.meta.item}</div>
            <div className="text-ink-soft">{info.meta.seller}</div>
            <div className="mt-3 text-2xl">{info.meta.total}</div>
          </div>
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault()
              setBusy(true)
              setError(undefined)
              try {
                await save({ cvv })
              } catch (err) {
                setError((err as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            <Field label="Card security code (CVV)" hint="Used for this purchase only, then forgotten. Your bank may also text you a code: send it to Impulse in chat.">
              <Input type="password" inputMode="numeric" maxLength={4} autoComplete="cc-csc" value={cvv} onChange={(e) => setCvv(e.target.value.replace(/\D/g, ''))} required />
            </Field>
            <ErrorText>{error}</ErrorText>
            <Button type="submit" size="lg" className="w-full" disabled={busy || cvv.length < 3}>
              {busy ? <Spinner /> : <ShieldCheck />} Approve and pay {info.meta.total}
            </Button>
            <p className="text-center text-xs text-ink-faint">You're responsible for purchases you approve. Nothing is charged until you approve.</p>
          </form>
        </div>
      </AuthShell>
    )
  }
  if (info.purpose === 'login' || info.purpose === 'card' || info.purpose === 'personal') {
    const title = info.purpose === 'login' ? `Save your ${info.meta.site ?? ''} login`.replace('  ', ' ') : info.purpose === 'card' ? 'Add a card' : 'Add your details'
    return (
      <AuthShell title={title} subtitle="Only for this request. Impulse never sees what you type here.">
        <VaultForm kind={info.purpose} {...(info.meta.site ? { site: info.meta.site } : {})} onSave={save} />
      </AuthShell>
    )
  }
  return <AuthShell title="Nothing to do here" subtitle="This link has no form." children={null} />
}

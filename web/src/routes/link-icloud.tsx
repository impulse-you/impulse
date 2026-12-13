// Link your iCloud email (R2.13), as Instinct does it: a code to their own number first, to confirm it is them
// before an email is linked, then the email they text from, then a code sent to that email over iMessage. Only then
// do texts from it reach their Impulse (web/icloud.ts on the server).
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { AuthShell, AuthSkeleton, signedOut, useMe } from '@/components/shell'
import { CodeInput } from '@/components/code-input'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { reason, toast } from '@/components/ui/toast'
import { useTitle } from '@/lib/page'
import { codeSentLine, formatPhone } from '@/lib/phone'

/** How long before another code may be asked for, as Instinct's "Send again in 24s". */
const WAIT_S = 30

function useCountdown(): [number, () => void, () => void] {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (left <= 0) return
    const t = window.setTimeout(() => setLeft((n) => n - 1), 1000)
    return () => window.clearTimeout(t)
  }, [left])
  return [left, () => setLeft(WAIT_S), () => setLeft(0)]
}

const linkClass = 'inline-flex min-h-10 items-center text-small text-ink-soft underline underline-offset-4 hover:text-ink'

export function LinkICloud() {
  const me = useMe()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [step, setStep] = useState<'number' | 'email' | 'code'>('number')
  const [via, setVia] = useState<string>()
  const [code, setCode] = useState('')
  const [grant, setGrant] = useState<string>()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [wait, startWait, endWait] = useCountdown()
  const asked = useRef(false)
  useTitle('Link your iCloud email')
  const phone = me.data?.user.phone ? formatPhone(me.data.user.phone) : ''

  const run = async (f: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await f()
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  const sendNumberCode = () => run(async () => {
    const r = await api<{ via: string }>('/me/icloud/start', {})
    setVia(r.via)
    startWait()
  })
  // The first code goes as the page opens, as Instinct's does.
  useEffect(() => {
    if (!me.data || asked.current) return
    asked.current = true
    void sendNumberCode()
  }, [me.data])

  if (me.isLoading) return <AuthSkeleton />
  if (signedOut(me.error)) {
    void navigate({ to: '/signin', search: { next: '/link-icloud' } })
    return null
  }

  const signOut = async () => {
    await api('/auth/signout', {}).catch(() => {})
    window.location.href = '/signin?next=%2Flink-icloud'
  }
  const signedInAs = (
    <div className="mt-8 space-y-1 text-small text-ink-faint">
      <p>Signed in as {phone}</p>
      <button type="button" className={linkClass} onClick={signOut}>Use a different account</button>
    </div>
  )

  if (step === 'number')
    return (
      <AuthShell title={via === 'whatsapp' ? 'Check WhatsApp' : 'Check your messages'} subtitle={`${via ? codeSentLine(via, phone) : 'Sending you a code.'} It confirms it's you before we link an email.`}>
        <CodeInput
          value={code}
          onChange={setCode}
          disabled={busy}
          errorId={error ? 'icloud-error' : undefined}
          onComplete={(v) => void run(async () => {
            const r = await api<{ grant: string }>('/me/icloud/confirm', { code: v })
            setGrant(r.grant)
            setCode('')
            // The wait was for the number's code: the first email code may go at once.
            endWait()
            setStep('email')
          })}
        />
        <ErrorText id="icloud-error">{error}</ErrorText>
        <div className="mt-4 space-y-1">
          <button type="button" className={linkClass} disabled={wait > 0 || busy} onClick={() => void sendNumberCode()}>{wait > 0 ? `Send again in ${wait}s` : "Didn't get a code? Send again"}</button>
          <div><button type="button" className={linkClass} onClick={() => void navigate({ to: '/settings' })}>Cancel and return to Settings</button></div>
        </div>
        <p className="mt-6 text-small text-ink-soft">Not your number? <button type="button" className={linkClass} onClick={signOut}>Sign in with your own</button></p>
      </AuthShell>
    )

  if (step === 'email')
    return (
      <AuthShell title="Link your iCloud email" subtitle={`Texts from the new address will reach the Impulse for ${phone}.`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              try {
                await api('/me/icloud/send', { grant, email })
                setStep('code')
              } finally {
                startWait()
              }
            })
          }}
        >
          <label className="block space-y-1.5">
            <span className="block text-small text-ink-soft">The email you text Impulse from</span>
            <Input type="email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@icloud.com" aria-invalid={!!error} aria-describedby={error ? 'icloud-error' : undefined} />
          </label>
          <ErrorText id="icloud-error">{error}</ErrorText>
          <Button type="submit" size="lg" className="w-full" disabled={!email.trim() || wait > 0} aria-busy={busy}>
            {busy ? <Spinner /> : null} {wait > 0 ? `Send again in ${wait}s` : 'Send code'}
          </Button>
        </form>
        <button type="button" className={`${linkClass} mt-4`} onClick={() => void navigate({ to: '/settings' })}>Cancel and return to Settings</button>
        {signedInAs}
      </AuthShell>
    )

  return (
    <AuthShell title="Check iMessage" subtitle={`Enter the code we sent to ${email.trim().toLowerCase()} over iMessage.`}>
      <CodeInput
        value={code}
        onChange={setCode}
        disabled={busy}
        errorId={error ? 'icloud-error' : undefined}
        onComplete={(v) => void run(async () => {
          await api('/me/icloud/verify', { grant, email, code: v })
          await qc.invalidateQueries({ queryKey: ['me'] })
          toast('iCloud email linked')
          void navigate({ to: '/settings' })
        })}
      />
      <ErrorText id="icloud-error">{error}</ErrorText>
      <div className="mt-4 space-y-1">
        <button type="button" className={linkClass} onClick={() => (setCode(''), setError(undefined), setStep('email'))}>Use a different email</button>
        <div><button type="button" className={linkClass} onClick={() => void navigate({ to: '/settings' })}>Cancel and return to Settings</button></div>
      </div>
      {signedInAs}
    </AuthShell>
  )
}

// Sign in / sign up (R1.2, R1.10, R1.12): country picker, phone number, a
// human check, one Send code button; then the 6-digit code with a resend
// countdown and "change number". New accounts go on to the profile form.
import { clearCaches } from '@/lib/chat-cache'
import { afterSignIn } from '@/lib/install'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js'
import { KeyRound } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { codeSentLine } from '@/lib/phone'
import type { startAuthentication } from '@simplewebauthn/browser'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { AuthShell, useMe } from '@/components/shell'
import { CountryPicker } from '@/components/country-picker'
import { track } from '@/lib/analytics'
import { reason } from '@/components/ui/toast'
import { useTitle } from '@/lib/page'
import { contentShown } from '@/lib/rum'
import { visitor } from '@/lib/boot'

interface AppConfig {
  turnstileSiteKey: string | null
  country: string | null
  siteUrl: string
}

declare global {
  interface Window {
    turnstile?: { render(el: HTMLElement, o: Record<string, unknown>): string; reset(id?: string): void }
  }
}

/**
 * The human check. One answer is good for one request, so after each code is asked for the check is run
 * again and a fresh answer is ready for "Resend code" (which used to send the spent one, and be refused).
 */
function useTurnstile(siteKey: string | null | undefined) {
  const ref = useRef<HTMLDivElement>(null)
  const [token, setToken] = useState<string>()
  const id = useRef<string | undefined>(undefined)
  // The check is over a megabyte of someone else's code. It is fetched when the person first types or taps,
  // or a few seconds after the page has drawn, whichever comes first: never while the page is still drawing,
  // and always well before Send can be pressed, however the number got into the field.
  const [wanted, setWanted] = useState(false)
  useEffect(() => {
    if (wanted) return
    const want = () => setWanted(true)
    const events = ['keydown', 'pointerdown', 'input'] as const
    for (const e of events) window.addEventListener(e, want, { once: true, passive: true })
    const t = setTimeout(want, 2500)
    return () => (clearTimeout(t), events.forEach((e) => window.removeEventListener(e, want)))
  }, [wanted])
  useEffect(() => {
    if (!siteKey || !ref.current || !wanted) return
    const mount = () => {
      if (!window.turnstile || !ref.current || id.current) return
      id.current = window.turnstile.render(ref.current, { sitekey: siteKey, callback: setToken, 'expired-callback': () => setToken(undefined), 'error-callback': () => setToken(undefined), appearance: 'interaction-only' })
    }
    if (window.turnstile) mount()
    else {
      const s = document.createElement('script')
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      s.async = true
      s.onload = mount
      document.head.appendChild(s)
    }
  }, [siteKey, wanted])
  return { ref, token, needed: !!siteKey, reset: () => (setToken(undefined), window.turnstile?.reset(id.current)) }
}

const names = new Intl.DisplayNames(['en'], { type: 'region' })

/** A best guess at the country from the browser's time zone, when the server can't tell. */
function countryFromTimeZone(): string | undefined {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const map: Record<string, string> = {
    'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Europe/London': 'GB', 'Asia/Dubai': 'AE', 'Asia/Singapore': 'SG', 'Australia/Sydney': 'AU',
    'Europe/Paris': 'FR', 'Europe/Berlin': 'DE', 'America/Toronto': 'CA', 'America/Sao_Paulo': 'BR', 'America/Mexico_City': 'MX', 'Asia/Tokyo': 'JP',
  }
  return map[tz] ?? (tz.startsWith('America/') ? 'US' : undefined)
}


export function SignIn({ mode }: { mode: 'signin' | 'start' }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const search = useSearch({ strict: false }) as { next?: string }
  // Already signed in: skip the form and go where they were headed.
  const me = useMe()
  const signedIn = me.data?.user
  // Signed out: no chat kept on this phone may show to whoever signs in next (lib/chat-cache.ts).
  useEffect(() => {
    if (me.isError) clearCaches()
  }, [me.isError])
  useEffect(() => {
    if (!signedIn) return
    if (!signedIn.name || !signedIn.email) void navigate({ to: '/profile', search: { next: search.next } })
    else window.location.replace(afterSignIn(search.next))
  }, [signedIn, navigate, search.next])
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => api<AppConfig>('/config') })
  const countries = useMemo(
    () => getCountries().map((c) => ({ code: c, name: names.of(c) ?? c, dial: getCountryCallingCode(c) })).sort((a, b) => a.name.localeCompare(b.name)),
    [],
  )
  const [country, setCountry] = useState<CountryCode>('US')
  const [touched, setTouched] = useState(false)
  useEffect(() => {
    const c = (cfg.data?.country ?? countryFromTimeZone()) as CountryCode | null | undefined
    if (!touched && c && countries.some((x) => x.code === c)) setCountry(c)
  }, [cfg.data, countries, touched])
  const [number, setNumber] = useState('')
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [wait, setWait] = useState(0)
  // Which way the last code went, and whether it is a second one, for the line under the title.
  const [sent, setSent] = useState<{ via?: string; again: boolean }>()
  const ts = useTurnstile(cfg.data?.turnstileSiteKey)

  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait(wait - 1), 1000)
  return () => clearTimeout(t)
  }, [wait])

  const phone = parsePhoneNumberFromString(number, country)
  const e164 = phone?.isValid() ? phone.number : undefined

  async function sendCode() {
    if (!e164) return setError('Enter a valid phone number.')
    setBusy(true)
    setError(undefined)
    try {
      const r = await api<{ via?: string }>('/auth/code', { phone: e164, turnstile: ts.token })
      setSent({ via: r.via, again: step === 'code' })
      track('code_requested')
      setStep('code')
      setWait(30)
    } catch (e) {
      setError(reason(e))
    } finally {
      // The answer just sent is spent either way: get a fresh one for the next request.
      ts.reset()
      setBusy(false)
    }
  }

  async function verify(value: string) {
    setBusy(true)
    setError(undefined)
    try {
      const r = await api<{ needsProfile: boolean; status: string; isNew?: boolean }>('/auth/verify', {
        phone: e164,
        code: value,
        country,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        invite: sessionStorage.getItem('impulse-invite') ?? undefined,
      })
      sessionStorage.removeItem('impulse-invite')
      visitor.signedOut = false
      await qc.resetQueries({ queryKey: ['me'] })
      track('signed_in', { new_account: !!r.isNew })
      if (r.needsProfile) void navigate({ to: '/profile', search: { next: search.next } })
      else window.location.href = afterSignIn(search.next)
    } catch (e) {
      setError(reason(e))
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  const site = cfg.data?.siteUrl ?? 'https://impulse.you'
  const title = step === 'code' ? 'Enter your code' : mode === 'signin' ? 'Sign in to Impulse' : 'Get started with Impulse'
  useTitle(step === 'code' ? 'Enter your code' : mode === 'signin' ? 'Sign in' : 'Get started')
  useEffect(() => contentShown(), [])
  // Signed in already (the server normally sends such a visit on before this page loads): nothing to show.
  if (signedIn) return null
  const waitingForCheck = ts.needed && !ts.token
  return (
    <AuthShell title={title} subtitle={step === 'code' ? codeSentLine(sent?.via, phone?.formatInternational() ?? e164 ?? '', sent?.again) : "Enter your phone number and we'll send you a code."}>
      {step === 'phone' ? (
        <form
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void sendCode()
          }}
        >
          <div className="flex gap-2">
            <CountryPicker value={country} onChange={(c) => (setTouched(true), setCountry(c))} />
            <Input
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              placeholder="Phone number"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              autoFocus
              aria-label="Phone number"
              aria-invalid={!!error}
              aria-describedby={error ? 'signin-error' : undefined}
            />
          </div>
          <ErrorText id="signin-error">{error}</ErrorText>
          <Button type="submit" className="w-full" size="lg" disabled={!e164 || waitingForCheck} aria-busy={busy}>
            {busy ? <Spinner /> : null} Send code
          </Button>
          {mode === 'signin' ? (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              size="lg"
              onClick={async () => {
                setError(undefined)
                try {
                  // Loaded when it is needed, not with the page.
                  const { startAuthentication } = await import('@simplewebauthn/browser')
                  const { key, options } = await api<{ key: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>('/auth/passkey/options', {})
                  const response = await startAuthentication({ optionsJSON: options })
                  const r = await api<{ needsProfile: boolean }>('/auth/passkey/verify', { key, response })
                  visitor.signedOut = false
                  await qc.resetQueries({ queryKey: ['me'] })
                  if (r.needsProfile) void navigate({ to: '/profile', search: { next: search.next } })
                  else window.location.href = afterSignIn(search.next)
                } catch (e) {
                  setError(e instanceof ApiError ? e.message : 'No passkey was used. Sign in with a code, then set one up in Settings.')
                }
              }}
            >
              <KeyRound aria-hidden /> Sign in with a passkey
            </Button>
          ) : null}
        </form>
      ) : (
        <div className="space-y-4">
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="123456"
            className="h-14 text-center text-2xl tracking-[0.5em]"
            value={code}
            autoFocus
            disabled={busy}
            aria-label="6-digit code"
            aria-invalid={!!error}
            aria-describedby={error ? 'signin-error' : undefined}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, '').slice(0, 6)
              setCode(v)
              if (v.length === 6) void verify(v)
            }}
          />
          {busy ? <p role="status" className="flex items-center justify-center gap-2 text-sm text-ink-soft"><Spinner /> Checking…</p> : null}
          <ErrorText id="signin-error">{error}</ErrorText>
          <div className="flex items-center justify-between text-sm">
            <button type="button" className="-mx-2 min-h-10 rounded-lg px-2 text-ink-soft underline-offset-4 hover:underline" onClick={() => (setStep('phone'), setCode(''), setError(undefined))}>
              Change number
            </button>
            <button type="button" className="-mx-2 min-h-10 rounded-lg px-2 text-ink-soft underline-offset-4 hover:underline disabled:no-underline disabled:opacity-60" disabled={wait > 0 || busy || waitingForCheck} onClick={() => void sendCode()}>
              {wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
            </button>
          </div>
        </div>
      )}
      {/* The human check lives outside both steps, so it is still there to answer for a resend. It only shows itself when it needs a tap. */}
      <div ref={ts.ref} className="flex justify-center [&_iframe]:mt-4" />
      {waitingForCheck && e164 ? <p role="status" className="mt-2 text-center text-xs text-ink-faint">Checking that you're human. If a box appears above, tap it.</p> : null}
      {step === 'phone' ? (
        <p className="mt-4 text-center text-xs leading-relaxed text-ink-faint">
          By continuing you agree to our <a className="rounded py-1.5 underline" href={`${site}/terms`}>Terms of Service</a>, <a className="rounded py-1.5 underline" href={`${site}/sms-terms`}>SMS Terms</a> and{' '}
          <a className="rounded py-1.5 underline" href={`${site}/privacy`}>Privacy Policy</a>, and to receive texts from Impulse, including sign-in codes, a welcome message and replies to your requests. Message frequency varies. Message and data rates may apply. Reply STOP to opt out, HELP for help.
        </p>
      ) : null}
    </AuthShell>
  )
}

// Sign in / sign up (R1.2, R1.10, R1.12): country picker, phone number, a
// human check, one Send code button; then the 6-digit code with a resend
// countdown and "change number". New accounts go on to the profile form.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js'
import { KeyRound } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { startAuthentication } from '@simplewebauthn/browser'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { AuthShell, useMe } from '@/components/shell'
import { CountryPicker } from '@/components/country-picker'
import { track } from '@/lib/analytics'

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

function useTurnstile(siteKey: string | null | undefined) {
  const ref = useRef<HTMLDivElement>(null)
  const [token, setToken] = useState<string>()
  const id = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!siteKey || !ref.current) return
    const mount = () => {
      if (!window.turnstile || !ref.current || id.current) return
      id.current = window.turnstile.render(ref.current, { sitekey: siteKey, callback: setToken, 'expired-callback': () => setToken(undefined), appearance: 'interaction-only' })
    }
    if (window.turnstile) mount()
    else {
      const s = document.createElement('script')
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      s.async = true
      s.onload = mount
      document.head.appendChild(s)
    }
  }, [siteKey])
  return { ref, token, reset: () => (setToken(undefined), window.turnstile?.reset(id.current)) }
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

/** Where to go once signed in: a same-site path asked for in ?next=, else Settings. */
function afterSignIn(next: string | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/settings'
}

export function SignIn({ mode }: { mode: 'signin' | 'start' }) {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { next?: string }
  // Already signed in: skip the form and go where they were headed.
  const me = useMe()
  const signedIn = me.data?.user
  useEffect(() => {
    if (!signedIn) return
    if (!signedIn.name || !signedIn.email) navigate({ to: '/profile' })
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
      await api('/auth/code', { phone: e164, turnstile: ts.token })
      track('code_requested')
      setStep('code')
      setWait(30)
    } catch (e) {
      setError((e as Error).message)
      ts.reset()
    } finally {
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
      track('signed_in', { new_account: !!r.isNew })
      if (r.needsProfile) navigate({ to: '/profile' })
      else window.location.href = afterSignIn(search.next)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong.')
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  const site = cfg.data?.siteUrl ?? 'https://impulse.you'
  if (me.isLoading || signedIn) return null
  return (
    <AuthShell title={step === 'code' ? 'Enter your code' : mode === 'signin' ? 'Sign in to Impulse' : 'Get started with Impulse'} subtitle={step === 'code' ? `We sent a 6-digit code to ${phone?.formatInternational() ?? e164}.` : "Enter your phone number and we'll send you a code."}>
      {step === 'phone' ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void sendCode()
          }}
        >
          <div className="flex gap-2">
            <CountryPicker value={country} onChange={(c) => (setTouched(true), setCountry(c))} />
            <Input type="tel" inputMode="tel" autoComplete="tel-national" placeholder="Phone number" value={number} onChange={(e) => setNumber(e.target.value)} autoFocus aria-label="Phone number" />
          </div>
          <div ref={ts.ref} />
          <ErrorText>{error}</ErrorText>
          <Button type="submit" className="w-full" size="lg" disabled={busy || !e164 || (!!cfg.data?.turnstileSiteKey && !ts.token)}>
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
                  const { key, options } = await api<{ key: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>('/auth/passkey/options', {})
                  const response = await startAuthentication({ optionsJSON: options })
                  const r = await api<{ needsProfile: boolean }>('/auth/passkey/verify', { key, response })
                  if (r.needsProfile) navigate({ to: '/profile' })
                  else window.location.href = afterSignIn(search.next)
                } catch (e) {
                  setError(e instanceof ApiError ? e.message : 'No passkey was used. Sign in with a code, then set one up in Settings.')
                }
              }}
            >
              <KeyRound /> Sign in with a passkey
            </Button>
          ) : null}
          <p className="text-center text-xs leading-relaxed text-ink-faint">
            By continuing you agree to our <a className="underline" href={`${site}/terms`}>Terms of Service</a>, <a className="underline" href={`${site}/sms-terms`}>SMS Terms</a> and{' '}
            <a className="underline" href={`${site}/privacy`}>Privacy Policy</a>, and to receive texts from Impulse, including sign-in codes, a welcome message and replies to your requests. Message frequency varies. Message and data rates may apply. Reply STOP to opt out, HELP for help.
          </p>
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
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, '').slice(0, 6)
              setCode(v)
              if (v.length === 6) void verify(v)
            }}
          />
          <ErrorText>{error}</ErrorText>
          <div className="flex items-center justify-between text-sm">
            <button className="text-ink-soft underline-offset-4 hover:underline" onClick={() => (setStep('phone'), setCode(''), setError(undefined))}>
              Change number
            </button>
            <button className="text-ink-soft underline-offset-4 hover:underline disabled:no-underline disabled:opacity-60" disabled={wait > 0 || busy} onClick={() => void sendCode()}>
              {wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
            </button>
          </div>
        </div>
      )}
    </AuthShell>
  )
}

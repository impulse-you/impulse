// Signing in and signing up, which are one thing: a phone number, then the six-digit code Impulse sends to it
// (on WhatsApp where it can, else by text). The same two calls the web client makes (web/src/routes/signin.tsx),
// with the same limits behind them. The app is handed its session as a token and keeps it in the keystore.
import { useEffect, useRef, useState } from 'react'
import { Linking, Pressable, ScrollView, View, type TextInputInstance } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import { useQuery } from '@tanstack/react-query'
import { getLocales } from 'expo-localization'
import Animated, { FadeIn } from 'react-native-reanimated'
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/min'
import { checkTitle, codeSentLine } from '@shared/phone'
import { BAD_PHONE, LEGAL_LEAD, LEGAL_LINKS, LEGAL_TAIL, PHONE_HINT } from '@shared/signin'
import { api, reason } from '@/lib/api'
import { COUNTRIES } from '@/lib/countries'
import { loadConfig } from '@/lib/device'
import { useSession } from '@/lib/session'
import { kept } from '@/lib/store'
import { CountryPicker } from '@/ui/CountryPicker'
import { useHumanCheck } from '@/ui/HumanCheck'
import { Button, ErrorLine, Field, Screen, T } from '@/ui/kit'
import { TYPE } from '@shared/tokens'

/** How long before another code can be asked for, as the server allows. */
const RESEND_S = 30

export default function SignIn() {
  const session = useSession()
  const cfg = useQuery({ queryKey: ['config'], queryFn: loadConfig, staleTime: Infinity })
  const [country, setCountry] = useState<string>('US')
  const [touched, setTouched] = useState(false)
  useEffect(() => {
    // Where the request came from as the server sees it, else the phone's own region.
    const guess = cfg.data?.country ?? getLocales()[0]?.regionCode ?? undefined
    if (!touched && guess && COUNTRIES.some((x) => x.code === guess)) setCountry(guess)
  }, [cfg.data, touched])
  const dial = COUNTRIES.find((x) => x.code === country)?.dial ?? ''
  const [number, setNumber] = useState('')
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [wait, setWait] = useState(0)
  const [sent, setSent] = useState<{ via?: string; again: boolean }>()
  // Whether a check is set up is known only once the server's settings have arrived.
  const check = useHumanCheck(cfg.data ? !!cfg.data.turnstileSiteKey : undefined)
  const codeField = useRef<TextInputInstance>(null)

  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])

  const phone = parsePhoneNumberFromString(number, country as CountryCode)
  const e164 = phone?.isValid() ? phone.number : undefined
  const waitingForCheck = check.token === undefined

  async function sendCode() {
    if (!e164) return setError(BAD_PHONE)
    setBusy(true)
    setError(undefined)
    try {
      const r = await api<{ via?: string }>('/auth/code', { phone: e164, turnstile: check.token })
      setSent({ ...(r.via ? { via: r.via } : {}), again: step === 'code' })
      setStep('code')
      setWait(RESEND_S)
    } catch (e) {
      setError(reason(e))
    } finally {
      // The answer just sent is spent either way: get a fresh one for the next request.
      check.reset()
      setBusy(false)
    }
  }

  async function verify(value: string) {
    setBusy(true)
    setError(undefined)
    try {
      // An invite link opened on this phone before signing up is sent with the code, and then forgotten.
      const invite = await kept.get<string>('invite')
      const r = await api<{ token: string }>('/auth/verify', { phone: e164, code: value, country, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(invite ? { invite } : {}) })
      if (invite) void kept.remove('invite')
      // The guarded screens change by themselves once the session is known: the profile form, the waitlist, or the app.
      await session.signIn(r.token)
    } catch (e) {
      setError(reason(e))
      setCode('')
      setBusy(false)
      codeField.current?.focus()
    }
  }

  const site = cfg.data?.siteUrl ?? 'https://impulse.you'
  return (
    <Screen>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 40, paddingBottom: 24, gap: 16 }}>
          {step === 'phone' ? (
            <Animated.View key="phone" entering={FadeIn.duration(180)} style={{ gap: 16 }}>
              <View style={{ gap: 8, marginBottom: 8 }}>
                <T v="title" accessibilityRole="header">Welcome to Impulse</T>
                <T tone="soft">{PHONE_HINT}</T>
              </View>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <CountryPicker value={country} onChange={(next) => (setTouched(true), setCountry(next))} />
                <View style={{ flex: 1 }}>
                  <Field
                    value={number}
                    onChangeText={setNumber}
                    placeholder="Phone number"
                    keyboardType="phone-pad"
                    autoComplete="tel-national"
                    textContentType="telephoneNumber"
                    autoFocus
                    returnKeyType="done"
                    onSubmitEditing={() => void sendCode()}
                    invalid={!!error}
                    accessibilityLabel="Phone number"
                    before={<T tone="soft" style={{ fontSize: 17 }}>+{dial}</T>}
                  />
                </View>
              </View>
              <ErrorLine>{error}</ErrorLine>
              <Button label="Send code" busy={busy ? 'Sending' : false} disabled={!e164 || waitingForCheck} onPress={() => void sendCode()} />
            </Animated.View>
          ) : (
            <Animated.View key="code" entering={FadeIn.duration(180)} style={{ gap: 16 }}>
              <View style={{ gap: 8, marginBottom: 8 }}>
                <T v="title" accessibilityRole="header">{checkTitle(sent?.via)}</T>
                <T tone="soft">{codeSentLine(sent?.via, phone?.formatInternational() ?? e164 ?? '', sent?.again)}</T>
              </View>
              <Field
                ref={codeField}
                value={code}
                onChangeText={(v) => {
                  const digits = v.replace(/\D/g, '').slice(0, 6)
                  setCode(digits)
                  // A full code sends itself, as it does on the web: nothing more to tap.
                  if (digits.length === 6 && !busy) void verify(digits)
                }}
                placeholder="000000"
                keyboardType="number-pad"
                autoComplete="sms-otp"
                textContentType="oneTimeCode"
                maxLength={6}
                autoFocus
                editable={!busy}
                invalid={!!error}
                accessibilityLabel="Six digit code"
                style={{ letterSpacing: 4, fontSize: TYPE.heading.size }}
              />
              {busy ? <T v="small" tone="soft" accessibilityLiveRegion="polite">Checking your code</T> : null}
              <ErrorLine>{error}</ErrorLine>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Quiet label="Change number" onPress={() => (setStep('phone'), setCode(''), setError(undefined))} />
                <Quiet label={wait > 0 ? `Resend code in ${wait}s` : 'Resend code'} disabled={wait > 0 || busy || waitingForCheck} onPress={() => void sendCode()} />
              </View>
            </Animated.View>
          )}
          {/* The human check lives outside both steps, so it is still there to answer for a resend. */}
          {check.view}
          {cfg.isError ? (
            // The server's settings never arrived, so the check cannot start: said plainly, with a way to try again.
            <Pressable accessibilityRole="button" onPress={() => void cfg.refetch()}>
              <T v="fine" tone="bad" style={{ textAlign: 'center' }}>Impulse could not be reached. Tap here to try again.</T>
            </Pressable>
          ) : check.stuck ? (
            // The check never answered, through every try.
            <Pressable accessibilityRole="button" onPress={check.retry}>
              <T v="fine" tone="bad" style={{ textAlign: 'center' }}>The check that you are human did not load. Tap here to try again.</T>
            </Pressable>
          ) : waitingForCheck && e164 ? (
            <T v="fine" tone="faint" style={{ textAlign: 'center' }}>Checking that you are human. If a box appears above, tap it.</T>
          ) : null}
          {step === 'phone' ? (
            <T v="fine" tone="faint" style={{ marginTop: 4 }}>
              {LEGAL_LEAD}
              {LEGAL_LINKS.map((l, i) => (
                <T key={l.path} v="fine" tone="faint">
                  {i === 0 ? '' : i === LEGAL_LINKS.length - 1 ? ' and ' : ', '}
                  <T v="fine" tone="faint" accessibilityRole="link" style={{ textDecorationLine: 'underline' }} onPress={() => void Linking.openURL(`${site}${l.path}`)}>
                    {l.label}
                  </T>
                </T>
              ))}
              {LEGAL_TAIL}
            </T>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  )
}

/** A line of text that is a button: the two small choices under the code. */
function Quiet({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} hitSlop={10} style={({ pressed }) => ({ minHeight: 40, justifyContent: 'center', opacity: disabled ? 0.5 : pressed ? 0.6 : 1 })}>
      <T v="small" tone="soft">{label}</T>
    </Pressable>
  )
}

// The one form after the first code: name, email, date of birth, gender. Impulse is for people 18 and over, and
// the server checks that (src/web/auth.ts saveProfile). The same form as the web client's (web/src/routes/profile.tsx).
import { useRef, useState } from 'react'
import { KeyboardAvoidingView, Pressable, ScrollView, View, type TextInputInstance } from 'react-native'
import { AGE_HINT, GENDERS } from '@shared/signin'
import { api, reason } from '@/lib/api'
import { birthDate } from '@/lib/birth'
import { startFirstRun } from '@/lib/first-run'
import { useSession } from '@/lib/session'
import { Button, ErrorLine, Field, Screen, T } from '@/ui/kit'
import { F, useTheme } from '@/theme'

export default function Profile() {
  const { c } = useTheme()
  const session = useSession()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [day, setDay] = useState('')
  const [month, setMonth] = useState('')
  const [year, setYear] = useState('')
  const [gender, setGender] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const emailRef = useRef<TextInputInstance>(null)
  const dayRef = useRef<TextInputInstance>(null)
  const monthRef = useRef<TextInputInstance>(null)
  const yearRef = useRef<TextInputInstance>(null)

  async function save() {
    const born = birthDate(day, month, year)
    if (!name.trim()) return setError('Please enter your name.')
    if (!born) return setError('Please enter your date of birth.')
    if (!gender) return setError('Please choose one of the options for gender.')
    setBusy(true)
    setError(undefined)
    try {
      await api('/me/profile', { name: name.trim(), email: email.trim(), birthDate: born, gender })
      // Someone who has just signed up is offered Google next, once (screens/ConnectGoogle.tsx).
      await startFirstRun()
      // The guarded screens move on once the server says the profile is there.
      await session.refresh()
    } catch (e) {
      setError(reason(e))
      setBusy(false)
    }
  }

  return (
    <Screen>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 40, paddingBottom: 24, gap: 18 }}>
          <View style={{ gap: 6, marginBottom: 6 }}>
            <T v="title" accessibilityRole="header">Tell us about you</T>
            <T tone="soft">So Impulse knows who it is working for.</T>
          </View>
          <Labelled label="Name">
            <Field value={name} onChangeText={setName} autoComplete="name" textContentType="name" autoCapitalize="words" returnKeyType="next" onSubmitEditing={() => emailRef.current?.focus()} accessibilityLabel="Name" />
          </Labelled>
          <Labelled label="Email">
            <Field ref={emailRef} value={email} onChangeText={setEmail} autoComplete="email" textContentType="emailAddress" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} returnKeyType="next" onSubmitEditing={() => dayRef.current?.focus()} accessibilityLabel="Email" />
          </Labelled>
          <Labelled label="Date of birth" hint={AGE_HINT}>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Field ref={dayRef} value={day} onChangeText={(v) => (setDay(v.replace(/\D/g, '').slice(0, 2)), v.length >= 2 ? monthRef.current?.focus() : undefined)} placeholder="Day" keyboardType="number-pad" maxLength={2} accessibilityLabel="Day of birth" />
              </View>
              <View style={{ flex: 1 }}>
                <Field ref={monthRef} value={month} onChangeText={(v) => (setMonth(v.replace(/\D/g, '').slice(0, 2)), v.length >= 2 ? yearRef.current?.focus() : undefined)} placeholder="Month" keyboardType="number-pad" maxLength={2} accessibilityLabel="Month of birth" />
              </View>
              <View style={{ flex: 1.3 }}>
                <Field ref={yearRef} value={year} onChangeText={(v) => setYear(v.replace(/\D/g, '').slice(0, 4))} placeholder="Year" keyboardType="number-pad" maxLength={4} accessibilityLabel="Year of birth" />
              </View>
            </View>
          </Labelled>
          <Labelled label="Gender">
            <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {GENDERS.map((g) => {
                const on = gender === g.value
                return (
                  <Pressable key={g.value} accessibilityRole="radio" accessibilityState={{ selected: on }} onPress={() => setGender(g.value)} style={{ height: 44, paddingHorizontal: 18, borderRadius: 22, justifyContent: 'center', backgroundColor: on ? c.ink : c.surface, borderWidth: 1, borderColor: on ? c.ink : c.line }}>
                    <T v="small" style={{ fontFamily: F.medium, color: on ? c.paper : c.ink }}>{g.label}</T>
                  </Pressable>
                )
              })}
            </View>
          </Labelled>
          <ErrorLine>{error}</ErrorLine>
          <Button label="Continue" busy={busy} onPress={() => void save()} />
          <Button label="Sign out" kind="quiet" size="md" onPress={() => void session.signOut()} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  )
}

function Labelled({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <T v="small" style={{ fontFamily: F.medium }}>{label}</T>
      {children}
      {hint ? <T v="fine" tone="faint">{hint}</T> : null}
    </View>
  )
}

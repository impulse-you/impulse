// The step after the profile form, as on the web: connect Google, so Impulse can read the day ahead and speak up
// when something needs the person. One tap opens the browser to do it, and "Not now" skips it for good. Either
// way the app goes on to the chat.
import { useEffect, useState } from 'react'
import { AppState, View } from 'react-native'
import { Image } from 'expo-image'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, HardDrive, Mail, Users } from 'lucide-react-native'
import { GOOGLE_PARTS, GOOGLE_STEP } from '@shared/signin'
import { api, reason } from '@/lib/api'
import { connectAccount } from '@/lib/connect'
import { endFirstRun } from '@/lib/first-run'
import { Button, ErrorLine, Screen, T } from '@/ui/kit'
import { Card, Row } from '@/ui/rows'
import { useTheme } from '@/theme'

const ICONS = { mail: Mail, calendar: CalendarDays, contacts: Users, drive: HardDrive } as const

export default function ConnectGoogle() {
  const { c, dark } = useTheme()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Array<{ id: string; connected: boolean }> }>('/connectors') })
  const done = !!list.data?.connectors.find((x) => x.id === 'google')?.connected
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // The connecting happens in the browser: looked at again when the app comes back to the front.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (now) => (now === 'active' ? void qc.invalidateQueries({ queryKey: ['connectors'] }) : undefined))
    return () => sub.remove()
  }, [qc])
  const go = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await connectAccount('google')
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Screen>
      <View style={{ flex: 1, paddingHorizontal: 24, paddingTop: 48, gap: 18 }}>
        <Image source={dark ? require('../../assets/brand/avatar-dark.png') : require('../../assets/brand/avatar-light.png')} style={{ width: 56, height: 56, alignSelf: 'center' }} />
        <View style={{ gap: 6 }}>
          <T v="title" accessibilityRole="header" style={{ textAlign: 'center' }}>{done ? GOOGLE_STEP.done : GOOGLE_STEP.title}</T>
          <T tone="soft" style={{ textAlign: 'center' }}>{done ? GOOGLE_STEP.doneLine : 'Connect Google so Impulse can speak up when something needs you.'}</T>
        </View>
        <Card>
          {GOOGLE_PARTS.map((p) => {
            const Icon = ICONS[p.key]
            return <Row key={p.key} icon={<Icon size={20} color={c.ink} />} label={p.name} sub={p.does} />
          })}
        </Card>
        <ErrorLine>{error}</ErrorLine>
      </View>
      <View style={{ paddingHorizontal: 24, paddingBottom: 24, gap: 10 }}>
        {done ? (
          <Button label="Continue" onPress={() => void endFirstRun()} />
        ) : (
          <>
            <Button label={GOOGLE_STEP.go} busy={busy} onPress={() => void go()} />
            <Button label={GOOGLE_STEP.skip} kind="outline" onPress={() => void endFirstRun()} />
          </>
        )}
      </View>
    </Screen>
  )
}

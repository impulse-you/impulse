// The design system on one screen (issue #394, docs/design.md): every scale of shared/tokens.ts and the parts made
// from them, in the theme being shown, as the web's /design page shows them. It is for building Impulse, so it exists
// only in a development build (Expo Go or a dev client) and sends anyone else back to the chat.
import { useRef, useState } from 'react'
import { Animated, Easing, ScrollView, View } from 'react-native'
import { Redirect, router } from 'expo-router'
import { ChevronLeft } from 'lucide-react-native'
import { BUBBLE, ELEVATION, MOTION, RADIUS, SPACE, TYPE, type TypeName } from '@shared/tokens'
import { Button, Field, Screen, T } from '@/ui/kit'
import { Card, Heading, Row, SheetTop, Toggle } from '@/ui/rows'
import { useTheme } from '@/theme'

const USE: Record<string, string> = {
  round: 'Buttons, chips, fields and avatars',
  surface: 'A message, a menu, a sheet, a dialog and the composer',
  card: 'A card or a row inside a surface',
  small: 'A thumbnail, a tag or a file’s icon',
  flat: 'Cards and fields on the paper',
  floating: 'A menu, a popover and the reply strip',
  overlay: 'A sheet or a dialog',
}

export default function Design() {
  const { c, dark } = useTheme()
  const [on, setOn] = useState(true)
  const moved = useRef((['quick', 'base', 'slow'] as const).map(() => new Animated.Value(0))).current
  const [out, setOut] = useState(false)
  if (!__DEV__) return <Redirect href="/" />
  const move = () => {
    const to = out ? 0 : 1
    setOut(!out)
    ;(['quick', 'base', 'slow'] as const).forEach((k, i) => Animated.timing(moved[i]!, { toValue: to, duration: MOTION[k], easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: true }).start())
  }
  return (
    <Screen edges={['top']}>
      <SheetTop title="Design" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 48, gap: 16 }}>
        <T tone="soft">Every scale Impulse is drawn from, in the theme you are seeing. A new screen takes its values from here.</T>

        <Heading>Colour</Heading>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {Object.entries(c).map(([k, hex]) => (
            <View key={k} style={{ width: 96, borderRadius: RADIUS.card, overflow: 'hidden', backgroundColor: c.surface, boxShadow: ELEVATION.flat[dark ? 'dark' : 'light'] }}>
              <View style={{ height: 40, backgroundColor: hex }} />
              <View style={{ padding: 8 }}>
                <T v="fine">{k}</T>
                <T v="fine" tone="soft">{hex}</T>
              </View>
            </View>
          ))}
        </View>

        <Heading>Type</Heading>
        <Card>
          {(Object.keys(TYPE) as TypeName[]).map((k) => (
            <View key={k} style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 2 }}>
              <T v={k}>Book a table for Friday</T>
              <T v="fine" tone="soft">
                {k}, {TYPE[k].size} on {TYPE[k].line}
              </T>
            </View>
          ))}
        </Card>

        <Heading>Corners</Heading>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          {(Object.keys(RADIUS) as Array<keyof typeof RADIUS>).map((k) => (
            <View key={k} style={{ width: 150, gap: 4 }}>
              <View style={{ height: 64, borderRadius: RADIUS[k], backgroundColor: c.mist }} />
              <T v="small">
                {k}, {RADIUS[k] >= 9999 ? 'fully round' : RADIUS[k]}
              </T>
              <T v="fine" tone="soft">{USE[k]}</T>
            </View>
          ))}
        </View>

        <Heading>Spacing</Heading>
        <Card>
          <View style={{ padding: 16, gap: 8 }}>
            {SPACE.filter((s) => s > 0).map((s) => (
              <View key={s} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <T v="fine" tone="soft" style={{ width: 24, textAlign: 'right' }}>{String(s)}</T>
                <View style={{ height: 12, width: s * 4, borderRadius: RADIUS.round, backgroundColor: c.ink }} />
              </View>
            ))}
          </View>
        </Card>

        <Heading>Elevation</Heading>
        {(Object.keys(ELEVATION) as Array<keyof typeof ELEVATION>).map((k) => (
          <View key={k} style={{ borderRadius: RADIUS.surface, backgroundColor: c.surface, padding: 16, boxShadow: ELEVATION[k][dark ? 'dark' : 'light'] }}>
            <T v="medium">{k}</T>
            <T v="fine" tone="soft">{USE[k]}</T>
          </View>
        ))}

        <Heading>Motion</Heading>
        <Card>
          <View style={{ padding: 16, gap: 12 }}>
            {(['quick', 'base', 'slow'] as const).map((k, i) => (
              <View key={k} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <T v="fine" tone="soft" style={{ width: 96 }}>
                  {k}, {MOTION[k]} ms
                </T>
                <Animated.View style={{ width: 12, height: 12, borderRadius: RADIUS.round, backgroundColor: c.ink, transform: [{ translateX: moved[i]!.interpolate({ inputRange: [0, 1], outputRange: [0, 160] }) }] }} />
              </View>
            ))}
            <Button label="Move them" kind="outline" size="sm" onPress={move} />
          </View>
        </Card>

        <Heading>Parts</Heading>
        <View style={{ gap: 8 }}>
          <Button label="Send it" />
          <Button label="Not now" kind="outline" />
          <Button label="Delete" kind="danger" />
        </View>
        <Field placeholder="Search your vault" accessibilityLabel="A field" />
        <Card>
          <Row label="Read my email" sub="Impulse reads new mail as it arrives." right={<Toggle label="Read my email" on={on} onChange={setOn} />} />
          <Row label="Daily summary" sub="Every morning at 8." />
        </Card>
        <View style={{ gap: 4 }}>
          <View style={{ alignSelf: 'flex-start', maxWidth: 280, borderRadius: BUBBLE.radius, backgroundColor: c.theirs, paddingHorizontal: BUBBLE.padX, paddingVertical: BUBBLE.padY }}>
            <T>Your table for four is booked for Friday at 8.</T>
          </View>
          <View style={{ alignSelf: 'flex-end', maxWidth: 280, borderRadius: BUBBLE.radius, backgroundColor: c.mine, paddingHorizontal: BUBBLE.padX, paddingVertical: BUBBLE.padY }}>
            <T style={{ color: c.mineInk }}>Thank you</T>
          </View>
        </View>
      </ScrollView>
    </Screen>
  )
}

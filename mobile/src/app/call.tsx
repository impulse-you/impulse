// Calling Impulse inside the app: talk, and Impulse answers aloud (local/voice/talk.ts). What is said goes into the
// conversation, so the call can be read back afterwards. The phone's own speech recognition does the listening, which
// Expo Go does not carry, so there the screen says the app's own build is needed.
import { useEffect } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { ChevronDown, Mic, MicOff, PhoneOff } from 'lucide-react-native'
import { RADIUS, TYPE } from '@shared/tokens'
import { endTalk, muteTalk, startTalk, useTalkState } from '@/local/voice/talk'
import { Mark } from '@/ui/Mark'
import { Round, Screen, T } from '@/ui/kit'
import { F, useTheme } from '@/theme'

const LINES = {
  off: 'Starting',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  muted: 'Muted',
  cannot: 'Talking to Impulse needs the microphone and the app’s own build. You can still send voice notes in the chat.',
} as const

export default function Call() {
  const { c } = useTheme()
  const talk = useTalkState()
  useEffect(() => {
    void startTalk()
    return () => endTalk()
  }, [])
  const leave = () => {
    endTalk()
    if (router.canGoBack()) router.back()
    else router.replace('/')
  }
  return (
    <Screen>
      <View style={{ flexDirection: 'row', paddingHorizontal: 12, paddingTop: 4 }}>
        <Round label="Close" onPress={leave}>
          <ChevronDown size={22} color={c.ink} />
        </Round>
      </View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24, paddingHorizontal: 32 }}>
        <Mark size={96} />
        <T accessibilityRole="header" style={{ fontFamily: F.serif, fontSize: TYPE.heading.size, lineHeight: 32 }}>Impulse</T>
        <T tone="soft" accessibilityLiveRegion="polite" style={{ textAlign: 'center' }}>{LINES[talk.at]}</T>
        {talk.heard ? <T v="small" tone="faint" style={{ textAlign: 'center' }} numberOfLines={4}>{talk.heard}</T> : null}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 40, paddingBottom: 48 }}>
        {talk.at !== 'cannot' ? (
          <Pressable accessibilityRole="button" accessibilityLabel={talk.at === 'muted' ? 'Unmute' : 'Mute'} onPress={() => muteTalk(talk.at !== 'muted')} style={{ width: 72, height: 72, borderRadius: RADIUS.round, backgroundColor: c.mist, alignItems: 'center', justifyContent: 'center' }}>
            {talk.at === 'muted' ? <MicOff size={28} color={c.ink} /> : <Mic size={28} color={c.ink} />}
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" accessibilityLabel="End call" onPress={leave} style={{ width: 72, height: 72, borderRadius: RADIUS.round, backgroundColor: c.danger, alignItems: 'center', justifyContent: 'center' }}>
          <PhoneOff size={28} color="#ffffff" />
        </Pressable>
      </View>
    </Screen>
  )
}

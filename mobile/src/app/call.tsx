// The screen of a call inside the app (issue #359): who is called, how long, and Mute, Speaker and End. Going Back
// leaves the call running, under a bar on the chat that returns here (CallBar).
import { useEffect } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { ChevronDown, Mic, MicOff, Phone, PhoneOff, Volume2 } from 'lucide-react-native'
import { useCallSeconds } from '@/call/clock'
import { calleeName, closeCall, endCall, setMuted, setSpeaker, startCall, useCall } from '@/call/session'
import { callLine, closesBySelf, onCall } from '@/call/steps'
import { ENDED_SHOWN_MS } from '@shared/call'
import { Round, Screen, T } from '@/ui/kit'
import { useTheme } from '@/theme'
import { RADIUS } from '@shared/tokens'

export default function Call() {
  const { c } = useTheme()
  const call = useCall()
  const going = onCall(call.at)
  const seconds = useCallSeconds(call.since, call.at === 'live')
  const leave = () => {
    if (!going) closeCall()
    if (router.canGoBack()) router.back()
    else router.replace('/')
  }
  // A call that ended closes its screen a moment later by itself, as the web's does. A failed one stays, with why.
  const ended = closesBySelf(call.at)
  useEffect(() => {
    if (!ended) return
    const t = setTimeout(leave, ENDED_SHOWN_MS)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended])

  return (
    <Screen>
      <View style={{ flexDirection: 'row', paddingHorizontal: 12, paddingTop: 4 }}>
        <Round label={going ? 'Back to Impulse. The call goes on.' : 'Close'} onPress={leave}>
          <ChevronDown size={22} color={c.ink} />
        </Round>
      </View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 24 }}>
        {/* The app's title, whose line height leaves room for the serif's tall letters: set by hand without one, the tops
            of V, I and k were cut off on Android (the owner's screenshot, 2026-12-13). */}
        <T v="title" accessibilityRole="header" style={{ textAlign: 'center' }}>{calleeName(call.to)}</T>
        <T tone={call.at === 'failed' ? 'bad' : 'soft'} accessibilityLiveRegion="polite" style={{ textAlign: 'center', fontSize: 17 }}>{callLine(call.at, seconds, call.why)}</T>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 32, paddingBottom: 40 }}>
        {going ? (
          <>
            <Toggle label={call.muted ? 'Unmute' : 'Mute'} on={call.muted} onPress={() => setMuted(!call.muted)}>
              {call.muted ? <MicOff size={24} color={c.paper} /> : <Mic size={24} color={c.ink} />}
            </Toggle>
            <Pressable accessibilityRole="button" accessibilityLabel="End call" onPress={endCall} style={{ width: 72, height: 72, borderRadius: RADIUS.round, backgroundColor: c.danger, alignItems: 'center', justifyContent: 'center' }}>
              <PhoneOff size={28} color="#ffffff" />
            </Pressable>
            <Toggle label={call.speaker ? 'Turn speaker off' : 'Speaker'} on={call.speaker} onPress={() => setSpeaker(!call.speaker)}>
              <Volume2 size={24} color={call.speaker ? c.paper : c.ink} />
            </Toggle>
          </>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Call again" onPress={() => startCall(call.to)} style={{ width: 72, height: 72, borderRadius: RADIUS.round, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center' }}>
            <Phone size={28} color={c.paper} />
          </Pressable>
        )}
      </View>
    </Screen>
  )
}

/** A round control that is filled while it is on. */
function Toggle({ label, on, onPress, children }: { label: string; on: boolean; onPress: () => void; children: React.ReactNode }) {
  const { c } = useTheme()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }} onPress={onPress} style={{ width: 60, height: 60, borderRadius: RADIUS.round, backgroundColor: on ? c.ink : c.surface, borderWidth: on ? 0 : 1, borderColor: c.line, alignItems: 'center', justifyContent: 'center' }}>
      {children}
    </Pressable>
  )
}

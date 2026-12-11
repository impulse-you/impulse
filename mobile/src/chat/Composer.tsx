// Where the person writes: one rounded bar floating at the bottom, with the field and, at its right, a mic that
// becomes a round ink Send once there is something to send. What is typed is kept on the phone for this chat, so
// leaving the app mid-sentence does not lose it. Attaching files is not offered yet (issue #348): there is no
// button for it.
//
// The mic records a voice note the way the web chat does: hold it to record and let go to send, slide left to
// throw the note away, slide up to keep recording without holding. A note shorter than a breath is not sent.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Linking, PanResponder, Pressable, TextInput, View } from 'react-native'
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio'
import * as Haptics from 'expo-haptics'
import { ArrowUp, Lock, Mic, Trash2 } from 'lucide-react-native'
import { clock } from '@shared/chat'
import { kept, PERSON } from '../lib/store'
import { F, ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { level, MAX_SECONDS, sentWhenFull, shape, worthKeeping } from './voice-shape'

/** The longest message the server takes (src/web/chat.ts). */
export const MAX_TEXT = 4000
/** How far the finger slides to throw a note away, and to lock the recording. */
const CANCEL_DX = -90
const LOCK_DY = -70
/** Speech, not music: one channel at a rate and size that keep a ten minute note small. */
const VOICE = { ...RecordingPresets.HIGH_QUALITY, sampleRate: 22050, numberOfChannels: 1, bitRate: 32000, isMeteringEnabled: true }

export interface VoiceNote { uri: string; seconds: number; waveform: number[] }

export function Composer({ thread, onSend, onVoice, above }: { thread: string; onSend: (text: string) => void; /** Given when this chat takes voice notes. */ onVoice?: (note: VoiceNote) => void; /** A bar above the field (the message being replied to). */ above?: ReactNode }) {
  const { c, dark } = useTheme()
  const [text, setText] = useState('')
  const key = `${PERSON}draft:${thread}`
  const loaded = useRef(false)
  useEffect(() => {
    void kept.get<string>(key).then((d) => {
      loaded.current = true
      if (d) setText((now) => now || d)
    })
  }, [key])
  useEffect(() => {
    if (!loaded.current) return
    const t = setTimeout(() => void (text ? kept.set(key, text) : kept.remove(key)), 400)
    return () => clearTimeout(t)
  }, [key, text])

  // ---- A voice note ---------------------------------------------------------------------------------------
  const recorder = useAudioRecorder(VOICE)
  const state = useAudioRecorderState(recorder, 100)
  /** idle, held (finger down), locked (recording goes on without the finger). */
  const [mode, setMode] = useState<'idle' | 'held' | 'locked'>('idle')
  const [throwing, setThrowing] = useState(false)
  const [note, setNote] = useState<string>()
  const levels = useRef<number[]>([])
  /** What the finger wants, which may change while the recorder is still starting. */
  const want = useRef<'record' | 'send' | 'cancel'>('cancel')
  const started = useRef(false)

  useEffect(() => {
    if (state.isRecording) levels.current.push(level(state.metering))
  }, [state.isRecording, state.metering, state.durationMillis])

  const finish = async (send: boolean) => {
    setMode('idle')
    setThrowing(false)
    if (!started.current) return
    started.current = false
    const seconds = state.durationMillis / 1000
    await recorder.stop().catch(() => undefined)
    await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined)
    const uri = recorder.uri
    if (send && uri && worthKeeping(seconds)) onVoice?.({ uri, seconds: Math.round(seconds), waveform: shape(levels.current) })
    levels.current = []
  }
  const finishRef = useRef(finish)
  finishRef.current = finish

  const start = async () => {
    setNote(undefined)
    want.current = 'record'
    const p = await AudioModule.requestRecordingPermissionsAsync()
    if (!p.granted) {
      setMode('idle')
      return setNote(p.canAskAgain ? 'Impulse needs the microphone to record a voice note.' : 'The microphone is turned off for Impulse. Tap here to allow it in Settings.')
    }
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
      await recorder.prepareToRecordAsync()
      levels.current = []
      recorder.record()
      started.current = true
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined)
      // The finger came off, or slid away, while the recorder was starting.
      if (want.current !== 'record') await finishRef.current(want.current === 'send')
    } catch {
      setMode('idle')
      setNote('The recording could not start. Please try again.')
    }
  }

  const modeRef = useRef(mode)
  modeRef.current = mode

  // Ten minutes is the longest note. A locked one is sent as it stands, and one still marked as held is not.
  useEffect(() => {
    if (state.isRecording && state.durationMillis >= MAX_SECONDS * 1000) void finishRef.current(sentWhenFull(modeRef.current))
  }, [state.isRecording, state.durationMillis])
  // What the gesture reads is set at once and never waits for the screen to draw. If the lift came before the hold
  // was drawn it would still see "idle", be ignored, and leave the recording running with nobody holding.
  const go = (next: 'held' | 'locked') => {
    modeRef.current = next
    setMode(next)
  }
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      // A new touch while a hold is still marked means the lift before it never arrived. The recording nobody is
      // holding is thrown away, so there is always a way out of it.
      if (modeRef.current === 'held') {
        want.current = 'cancel'
        return void finishRef.current(false)
      }
      if (modeRef.current !== 'idle') return
      go('held')
      void start()
    },
    onPanResponderMove: (_e, g) => {
      if (modeRef.current !== 'held') return
      if (g.dy < LOCK_DY) return go('locked')
      setThrowing(g.dx < CANCEL_DX)
    },
    onPanResponderRelease: (_e, g) => {
      if (modeRef.current !== 'held') return
      const send = g.dx >= CANCEL_DX
      want.current = send ? 'send' : 'cancel'
      void finishRef.current(send)
    },
    onPanResponderTerminate: () => {
      if (modeRef.current !== 'held') return
      want.current = 'cancel'
      void finishRef.current(false)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [])

  const ready = text.trim().length > 0
  const send = () => {
    const say = text.trim()
    if (!say) return
    onSend(say)
    setText('')
  }
  const recording = mode !== 'idle'
  return (
    <View style={{ marginHorizontal: 12, marginBottom: 8 }}>
      {note ? (
        <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings().catch(() => undefined)} style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <T v="fine" tone="soft" style={{ textAlign: 'center' }}>{note}</T>
        </Pressable>
      ) : null}
      {mode === 'held' ? (
        <View style={[{ position: 'absolute', right: 6, bottom: 66, width: 44, height: 44, borderRadius: 22, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }, ring(c, dark)]}>
          <Lock size={18} color={c.inkSoft} />
        </View>
      ) : null}
      <View style={[{ borderRadius: 28, backgroundColor: c.surface }, ring(c, dark)]}>
        {above}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', minHeight: 56, paddingLeft: recording ? 8 : 20, paddingRight: 8 }}>
          {recording ? (
            <View style={{ flex: 1, height: 56, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              {mode === 'locked' ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Throw this voice note away" onPress={() => void finish(false)} hitSlop={8} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
                  <Trash2 size={20} color={c.bad} />
                </Pressable>
              ) : (
                <View style={{ width: 12 }} />
              )}
              <View accessibilityLabel="Recording" style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: c.bad }} />
              <T style={{ fontFamily: F.medium, minWidth: 44 }}>{clock(state.durationMillis / 1000)}</T>
              <T v="small" tone={throwing ? 'bad' : 'faint'} numberOfLines={1} style={{ flex: 1 }}>
                {mode === 'locked' ? 'Recording' : throwing ? 'Let go to throw it away' : 'Slide left to cancel, up to lock'}
              </T>
            </View>
          ) : (
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="Message"
              placeholderTextColor={c.inkFaint}
              selectionColor={c.ink}
              cursorColor={c.ink}
              multiline
              rows={1}
              maxLength={MAX_TEXT}
              accessibilityLabel="Message"
              style={{ flex: 1, fontFamily: F.sans, fontSize: 17, lineHeight: 23, color: c.ink, maxHeight: 140, paddingTop: 16, paddingBottom: 16 }}
            />
          )}
          <View style={{ height: 56, justifyContent: 'center' }}>
            {mode === 'locked' || ready || !onVoice ? (
              <Pressable accessibilityRole="button" accessibilityLabel={mode === 'locked' ? 'Send voice note' : 'Send'} disabled={mode !== 'locked' && !ready} onPress={mode === 'locked' ? () => void finish(true) : send} hitSlop={6} style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center', opacity: mode !== 'locked' && !ready ? 0.3 : pressed ? 0.8 : 1 })}>
                <ArrowUp size={20} color={c.paper} strokeWidth={2.5} />
              </Pressable>
            ) : (
              <View {...pan.panHandlers} accessibilityRole="button" accessibilityLabel="Hold to record a voice note" style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: mode === 'held' ? c.ink : 'transparent' }}>
                <Mic size={21} color={mode === 'held' ? c.paper : c.ink} />
              </View>
            )}
          </View>
        </View>
      </View>
    </View>
  )
}

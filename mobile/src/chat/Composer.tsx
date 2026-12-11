// Where the person writes: one rounded bar floating at the bottom, with the field and, at its right, a mic that
// becomes a round ink Send once there is something to send. What is typed is kept on the phone for this chat, so
// leaving the app mid-sentence does not lose it.
//
// A tap on the mic records a voice note, as Instinct's app does: the bar becomes a cross, a red stop, the note's
// shape as it is spoken, its length and Send. Stop keeps the note to be played, sent or thrown away. Only the
// person's own Send sends it (voice-steps.ts is the rule). A note shorter than a breath is not sent.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AppState, BackHandler, Linking, Pressable, TextInput, View } from 'react-native'
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus, useAudioRecorder, useAudioRecorderState } from 'expo-audio'
import * as Haptics from 'expo-haptics'
import { ArrowUp, Mic, Pause, Play, Square, X } from 'lucide-react-native'
import { clock } from '@shared/chat'
import { kept, PERSON } from '../lib/store'
import { F, ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { bars } from './bars'
import { level, MAX_SECONDS, shape, worthKeeping } from './voice-shape'
import { voiceStep, type VoiceAt, type VoiceDo, type VoiceEvent } from './voice-steps'

/** The longest message the server takes (src/web/chat.ts). */
export const MAX_TEXT = 4000
/** Speech, not music: one channel at a rate and size that keep a ten minute note small. */
const VOICE = { ...RecordingPresets.HIGH_QUALITY, sampleRate: 22050, numberOfChannels: 1, bitRate: 32000, isMeteringEnabled: true }
/** How many moments of loudness the bar draws while a note is being spoken. */
const LIVE_BARS = 40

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
  const [at, setAt] = useState<VoiceAt>('idle')
  const atRef = useRef<VoiceAt>('idle')
  /** The note that was stopped and is waiting to be played, sent or thrown away. */
  const [note, setNote] = useState<VoiceNote>()
  const noteRef = useRef<VoiceNote | undefined>(undefined)
  const [hint, setHint] = useState<string>()
  const levels = useRef<number[]>([])
  /** The recorder is being started, is running, and has been seen running. */
  const starting = useRef(false)
  const live = useRef(false)
  const seen = useRef(false)
  /** What was asked for while the recorder was still starting. */
  const wanted = useRef<VoiceDo | undefined>(undefined)
  const length = useRef(0)

  if (state.isRecording) length.current = state.durationMillis
  useEffect(() => {
    if (!state.isRecording) return
    seen.current = true
    levels.current.push(level(state.metering))
  }, [state.isRecording, state.metering, state.durationMillis])

  const keep = (n: VoiceNote | undefined) => {
    noteRef.current = n
    setNote(n)
  }
  const rest = () => {
    atRef.current = 'idle'
    setAt('idle')
    keep(undefined)
  }

  /** Stops the recorder and gives what it recorded. */
  const end = async (): Promise<VoiceNote | undefined> => {
    if (!live.current) return noteRef.current
    live.current = false
    seen.current = false
    const seconds = length.current / 1000
    await recorder.stop().catch(() => undefined)
    await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined)
    const uri = recorder.uri
    const got = uri ? { uri, seconds: Math.round(seconds * 10) / 10, waveform: shape(levels.current) } : undefined
    levels.current = []
    length.current = 0
    return got
  }

  const act = async (what: VoiceDo) => {
    if (what === 'begin') return void begin()
    // The recorder is still starting: what was asked is done the moment it has.
    if (starting.current) return void (wanted.current = what)
    const got = await end()
    const enough = !!got && worthKeeping(got.seconds)
    if (what === 'end') {
      if (enough) return keep(got)
      rest()
      return setHint('That voice note was too short to keep.')
    }
    keep(undefined)
    if (what === 'send') {
      if (enough) onVoice?.(got)
      else setHint('That voice note was too short to send.')
    }
  }

  const on = (event: VoiceEvent) => {
    const next = voiceStep(atRef.current, event)
    if (next.at !== atRef.current) {
      atRef.current = next.at
      setAt(next.at)
    }
    if (next.do) void act(next.do)
  }
  const onRef = useRef(on)
  onRef.current = on

  const begin = async () => {
    setHint(undefined)
    starting.current = true
    wanted.current = undefined
    try {
      const p = await AudioModule.requestRecordingPermissionsAsync()
      if (!p.granted) {
        starting.current = false
        on('refused')
        return setHint(p.canAskAgain ? 'Impulse needs the microphone to record a voice note.' : 'The microphone is turned off for Impulse. Tap here to allow it in Settings.')
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
      await recorder.prepareToRecordAsync()
      levels.current = []
      length.current = 0
      recorder.record()
      live.current = true
      starting.current = false
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined)
      // Stop, Send or the cross was pressed while the recorder was starting.
      const late = wanted.current
      wanted.current = undefined
      if (late) await act(late)
    } catch {
      starting.current = false
      live.current = false
      on('refused')
      setHint('The recording could not start. Please try again.')
    }
  }

  // Ten minutes is the longest note. It stops there and waits: nothing but Send ever sends it.
  useEffect(() => {
    if (state.isRecording && state.durationMillis >= MAX_SECONDS * 1000) onRef.current('full')
  }, [state.isRecording, state.durationMillis])
  // The phone took the microphone (a call came in): what was recorded is kept.
  useEffect(() => {
    if (atRef.current === 'recording' && live.current && seen.current && !state.isRecording) onRef.current('cut')
  }, [state.isRecording])
  // Leaving the app stops a recording and keeps it.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (now) => {
      if (now !== 'active') onRef.current('away')
    })
    return () => sub.remove()
  }, [])
  // Back stops a recording, and Back again throws the note away. With nothing recorded it is the phone's own.
  const recording = at !== 'idle'
  useEffect(() => {
    if (!recording) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onRef.current('back')
      return true
    })
    return () => sub.remove()
  }, [recording])

  const ready = text.trim().length > 0
  const send = () => {
    const say = text.trim()
    if (!say) return
    onSend(say)
    setText('')
  }
  const round = { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' } as const
  return (
    <View style={{ marginHorizontal: 12, marginBottom: 8 }}>
      {hint ? (
        <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings().catch(() => undefined)} style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <T v="fine" tone="soft" style={{ textAlign: 'center' }}>{hint}</T>
        </Pressable>
      ) : null}
      <View style={[{ borderRadius: 28, backgroundColor: c.surface }, ring(c, dark)]}>
        {above}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', minHeight: 56, paddingLeft: recording ? 8 : 20, paddingRight: 8 }}>
          {recording ? (
            <View style={{ flex: 1, height: 56, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Pressable accessibilityRole="button" accessibilityLabel="Throw this voice note away" onPress={() => on('discard')} hitSlop={6} style={round}>
                <X size={20} color={c.inkSoft} />
              </Pressable>
              {at === 'recording' ? (
                <>
                  <Pressable accessibilityRole="button" accessibilityLabel="Stop recording" onPress={() => on('stop')} hitSlop={6} style={[round, { backgroundColor: `${c.bad}22` }]}>
                    <Square size={15} color={c.bad} fill={c.bad} />
                  </Pressable>
                  <View accessibilityLabel="Recording" style={{ flex: 1, height: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 2, overflow: 'hidden' }}>
                    {levels.current.slice(-LIVE_BARS).map((l, i) => (
                      <View key={i} style={{ width: 2, height: Math.round(3 + (l / 100) * 22), borderRadius: 1, backgroundColor: c.ink }} />
                    ))}
                  </View>
                  <T v="small" tone="soft" style={{ minWidth: 36, textAlign: 'right' }}>{clock(state.durationMillis / 1000)}</T>
                </>
              ) : note ? (
                <Listen note={note} />
              ) : (
                <View style={{ flex: 1 }} />
              )}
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
            {recording || ready || !onVoice ? (
              <Pressable accessibilityRole="button" accessibilityLabel={recording ? 'Send voice note' : 'Send'} disabled={!recording && !ready} onPress={recording ? () => on('send') : send} style={[round, { backgroundColor: recording || ready ? c.ink : c.mist }]}>
                <ArrowUp size={20} color={c.paper} strokeWidth={2.5} />
              </Pressable>
            ) : (
              <Pressable accessibilityRole="button" accessibilityLabel="Record a voice note" onPress={() => on('start')} hitSlop={6} style={round}>
                <Mic size={21} color={c.ink} />
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </View>
  )
}

/** A stopped note, to be heard before it is sent: play, its shape filling as it plays, and its length. */
function Listen({ note }: { note: VoiceNote }) {
  const { c } = useTheme()
  const player = useAudioPlayer(note.uri, { updateInterval: 100 })
  const status = useAudioPlayerStatus(player)
  const total = status.duration || note.seconds
  const done = total ? Math.min(1, status.currentTime / total) : 0
  const shapeOf = bars(note.waveform, LIVE_BARS)
  const Icon = status.playing ? Pause : Play
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={status.playing ? 'Pause voice note' : 'Play voice note'}
        hitSlop={6}
        onPress={() => {
          if (status.playing) return player.pause()
          if (total && status.currentTime >= total - 0.05) void player.seekTo(0)
          player.play()
        }}
        style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }}
      >
        <Icon size={20} color={c.ink} />
      </Pressable>
      <View style={{ flex: 1, height: 28, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
        {shapeOf.map((h, i) => (
          <View key={i} style={{ flex: 1, height: Math.round(3 + h * 22), borderRadius: 1, backgroundColor: i / shapeOf.length < done ? c.ink : c.inkFaint }} />
        ))}
      </View>
      <T v="small" tone="soft" style={{ minWidth: 36, textAlign: 'right' }}>{clock(status.playing || status.currentTime > 0 ? status.currentTime : note.seconds)}</T>
    </>
  )
}

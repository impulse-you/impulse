// Where the person writes: one rounded bar floating at the bottom, with a plus, the field and, at its right, a mic
// that becomes a round ink Send once there is something to send. What is typed is kept on the phone for this chat,
// so leaving the app mid-sentence does not lose it.
//
// The plus opens a small menu: the camera, the photo library, files, and a voice note. What is picked sits in the
// bar as a row of small pictures above the field, each with a cross. The field is their caption, and Send sends
// them as one message (shared/attach.ts holds the count and the size one message carries).
//
// A tap on the mic records a voice note, as Instinct's app does: the bar becomes a cross, a red stop, the note's
// shape as it is spoken, its length and Send. Stop keeps the note to be played, sent or thrown away. Only the
// person's own Send sends it (voice-steps.ts is the rule). A note shorter than a breath is not sent.
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { AppState, BackHandler, Dimensions, Keyboard, Linking, Pressable, ScrollView, TextInput, View } from 'react-native'
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus, useAudioRecorder, useAudioRecorderState } from 'expo-audio'
import * as Haptics from 'expo-haptics'
import { Image } from 'expo-image'
import { ArrowUp, FileText, Mic, Pause, Play, Plus, Square, X } from 'lucide-react-native'
import { MAX_ITEMS, MAX_MB, take, tooBig } from '@shared/attach'
import { clock, size as fileSize } from '@shared/chat'
import { fromCamera, fromFiles, fromLibrary, lost, type Picked } from '../lib/attach'
import { kept, PERSON } from '../lib/store'
import { F, ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { AttachMenu, type Attach } from './AttachMenu'
import { bars } from './bars'
import { level, MAX_SECONDS, shape, worthKeeping } from './voice-shape'
import { askToListen, canListen, useSpeechRecorder } from '@/local/voice/recorder'
import { voiceStep, type VoiceAt, type VoiceDo, type VoiceEvent } from './voice-steps'
import { RADIUS } from '@shared/tokens'

/** The longest message the server takes (src/web/chat.ts). */
export const MAX_TEXT = 4000
/** Speech, not music: one channel at a rate and size that keep a ten minute note small. */
const VOICE = { ...RecordingPresets.HIGH_QUALITY, sampleRate: 22050, numberOfChannels: 1, bitRate: 32000, isMeteringEnabled: true }
/** How a line ends when a tap on it opens the phone's settings for Impulse. */
const TO_SETTINGS = 'Tap here to allow it in Settings.'
/** How many moments of loudness the bar draws while a note is being spoken. */
const LIVE_BARS = 40

export interface VoiceNote { uri: string; seconds: number; waveform: number[]; /** What was said, where the phone recognised it. */ transcript?: string }

export function Composer({ thread, onSend, onVoice, above, focus = 0 }: { /** Each time it changes the field takes the cursor and the keyboard opens (a reply was started). */ focus?: number; thread: string; onSend: (text: string, picked: Picked[]) => void; /** Given when this chat takes voice notes. */ onVoice?: (note: VoiceNote) => void; /** A bar above the field (the message being replied to). */ above?: ReactNode }) {
  const { c, dark } = useTheme()
  const [text, setText] = useState('')
  const key = `${PERSON}draft:${thread}`
  const loaded = useRef(false)
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  // A reply started by a swipe or the menu opens the keyboard at once, as in Instinct's app (the owner, 2026-12-12).
  // A moment later, so a screen that just opened (a thread) has finished sliding in: a field asked earlier is not given
  // the keyboard on Android.
  useEffect(() => {
    if (!focus) return
    const t = setTimeout(() => field.current?.focus(), 350)
    return () => clearTimeout(t)
  }, [focus])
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
  // Where the phone can, a note is recorded through its own speech recognition, which also gives the words Impulse
  // reads (local/voice/recorder.ts). Expo Go has none: there expo-audio records it, with no words.
  const audio = useAudioRecorder(VOICE)
  const audioState = useAudioRecorderState(audio, 100)
  const speech = useSpeechRecorder()
  const listens = canListen()
  const recorder = listens ? speech.recorder : audio
  const state = listens ? speech.state : audioState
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
    const got = uri ? { uri, seconds: Math.round(seconds * 10) / 10, waveform: shape(levels.current), ...(listens ? { transcript: speech.recorder.transcript } : {}) } : undefined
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
      const p = listens ? await askToListen() : await AudioModule.requestRecordingPermissionsAsync()
      if (!p.granted) {
        starting.current = false
        on('refused')
        return setHint(p.canAskAgain ? 'Impulse needs the microphone to record a voice note.' : `The microphone is turned off for Impulse. ${TO_SETTINGS}`)
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
      await recorder.prepareToRecordAsync()
      levels.current = []
      length.current = 0
      recorder.record()
      live.current = true
      starting.current = false
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined)
      // Stop, Send or the cross was pressed while the recorder was starting, or the app was left meanwhile.
      const late = wanted.current ?? (AppState.currentState === 'active' ? undefined : 'end')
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
  // Leaving the app stops a recording and keeps it. The phone's own question about the microphone also takes the
  // screen for a moment, while the recorder is still starting: that is not leaving.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (now) => {
      if (now !== 'active' && !starting.current) onRef.current('away')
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

  // ---- What is attached ----------------------------------------------------------------------------------
  const [picked, setPicked] = useState<Picked[]>([])
  const [menu, setMenu] = useState<{ left: number; bottom: number }>()
  const plus = useRef<ComponentRef<typeof View>>(null)
  const add = (more: Picked[]) => {
    if (!more.length) return
    setPicked((have) => {
      const { list, left } = take(have, more)
      if (left) setHint(`One message carries ${MAX_ITEMS} at most. ${left === 1 ? 'One was' : `${left} were`} left out.`)
      return list
    })
  }
  // A photo the camera took while Android had ended the app behind it.
  useEffect(() => {
    void lost().then(add)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const openMenu = () => {
    setHint(undefined)
    const show = () => plus.current?.measureInWindow((x, y) => setMenu({ left: Math.max(8, x - 6), bottom: Math.max(8, Dimensions.get('window').height - y + 10) }))
    // The bar moves down as the keyboard leaves: the card is placed once it has.
    if (!Keyboard.isVisible()) return show()
    const once = Keyboard.addListener('keyboardDidHide', () => {
      once.remove()
      setTimeout(show, 60)
    })
    Keyboard.dismiss()
  }
  const pick = async (what: Attach) => {
    setMenu(undefined)
    if (what === 'voice') return on('start')
    try {
      if (what === 'library') return add(await fromLibrary(MAX_ITEMS - picked.length))
      if (what === 'files') return add(await fromFiles())
      const shot = await fromCamera()
      if ('refused' in shot) return setHint(shot.refused === 'ask' ? 'Impulse needs the camera to take a photo.' : `The camera is turned off for Impulse. ${TO_SETTINGS}`)
      add(shot.picked)
    } catch {
      setHint('That could not be opened. Please try again.')
    }
  }
  const heavy = picked.filter((p) => tooBig(p.size))

  const ready = (text.trim().length > 0 || picked.length > 0) && !heavy.length
  const send = () => {
    const say = text.trim()
    if (!ready) return
    onSend(say, picked)
    // The draft goes at once, not after the pause it is kept with: a thread opened by this message must not find it.
    void kept.remove(key)
    setText('')
    setPicked([])
    setHint(undefined)
  }
  const round = { width: 40, height: 40, borderRadius: RADIUS.round, alignItems: 'center', justifyContent: 'center' } as const
  return (
    <View style={{ marginHorizontal: 12, marginBottom: 8 }}>
      {hint ? (
        // Only a line that says so opens the phone's settings. The others are just read.
        <Pressable accessibilityRole={hint.endsWith(TO_SETTINGS) ? 'button' : 'text'} disabled={!hint.endsWith(TO_SETTINGS)} onPress={() => void Linking.openSettings().catch(() => undefined)} style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <T v="fine" tone="soft" style={{ textAlign: 'center' }}>{hint}</T>
        </Pressable>
      ) : null}
      <View style={[{ borderRadius: RADIUS.surface, backgroundColor: c.surface }, ring(c, dark)]}>
        {above}
        {picked.length && !recording ? (
          <View style={{ paddingTop: 12 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingHorizontal: 12 }}>
              {picked.map((p, i) => (
                <View key={`${p.uri}:${i}`} accessibilityLabel={p.name} style={{ width: 68, height: 68, borderRadius: 14, overflow: 'hidden', backgroundColor: c.mist, alignItems: 'center', justifyContent: 'center', borderWidth: tooBig(p.size) ? 1.5 : 0, borderColor: c.bad }}>
                  {p.kind === 'file' ? (
                    <View style={{ alignItems: 'center', gap: 4, paddingHorizontal: 8 }}>
                      <FileText size={20} color={c.inkSoft} />
                      <T v="fine" tone="soft" numberOfLines={1}>{p.name}</T>
                    </View>
                  ) : (
                    <Image source={{ uri: p.uri }} style={{ width: '100%', height: '100%' }} contentFit="cover" />
                  )}
                  {p.kind === 'video' ? (
                    <View style={{ position: 'absolute', left: 5, bottom: 5, width: 20, height: 20, borderRadius: RADIUS.round, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
                      <Play size={10} color="#fff" fill="#fff" />
                    </View>
                  ) : null}
                  <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${p.name}`} onPress={() => setPicked((all) => all.filter((_, j) => j !== i))} hitSlop={8} style={{ position: 'absolute', top: 4, right: 4, width: 22, height: 22, borderRadius: RADIUS.round, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
                    <X size={13} color="#fff" strokeWidth={2.5} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
            {heavy.length ? (
              <T v="fine" tone="bad" style={{ paddingHorizontal: 16, paddingTop: 8 }}>
                {heavy.length === 1 ? `${heavy[0]!.name} is ${fileSize(heavy[0]!.size ?? 0)}.` : `${heavy.length} of these are too big.`} Impulse takes files up to {MAX_MB} MB. Remove {heavy.length === 1 ? 'it' : 'them'} to send the rest.
              </T>
            ) : null}
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', minHeight: 56, paddingLeft: 8, paddingRight: 8 }}>
          {recording ? null : (
            <View ref={plus} collapsable={false} style={{ height: 56, justifyContent: 'center' }}>
              <Pressable accessibilityRole="button" accessibilityLabel="Attach" onPress={openMenu} hitSlop={6} style={round}>
                <Plus size={22} color={c.ink} />
              </Pressable>
            </View>
          )}
          {recording ? (
            <View style={{ flex: 1, height: 56, flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 12 }}>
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
              ref={field}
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
              style={{ flex: 1, fontFamily: F.sans, fontSize: 17, lineHeight: 23, color: c.ink, maxHeight: 140, paddingTop: 16, paddingBottom: 16, paddingLeft: 4 }}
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
      <AttachMenu at={menu} voice={!!onVoice} onClose={() => setMenu(undefined)} onPick={(what) => void pick(what)} />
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
        style={{ width: 40, height: 40, borderRadius: RADIUS.round, alignItems: 'center', justifyContent: 'center' }}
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

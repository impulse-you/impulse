// A voice message, as a light pill with a hairline ring: a dark round play button, its shape as bars, and its
// length. While it is still going up, its type and size stand where the length will be. What was said is written
// under it when Impulse has it in words. The sound is fetched only when someone presses play: a conversation full of
// voice messages opens no players until then.
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio'
import { Pause, Play } from 'lucide-react-native'
import { clock, type ChatFile } from '@shared/chat'
import { T } from '../ui/kit'
import { bars, goingUp } from './bars'
import { RADIUS } from '@shared/tokens'

export function VoiceRow({ audio, text, fg, soft, back, sending }: { audio: ChatFile | undefined; text: string; fg: string; soft: string; /** The pill's own colour, for the mark on the play button. */ back: string; sending?: boolean }) {
  const [armed, setArmed] = useState(false)
  const note = sending ? goingUp(audio) : undefined
  return (
    <View style={{ gap: 8, minWidth: 228 }}>
      {armed && audio ? <Playing audio={audio} fg={fg} soft={soft} back={back} /> : <Row playing={false} done={0} audio={audio} fg={fg} soft={soft} back={back} note={note} onPress={() => setArmed(true)} />}
      {text ? <T v="small" style={{ color: soft }}>{text}</T> : null}
    </View>
  )
}

function Playing({ audio, fg, soft, back }: { audio: ChatFile; fg: string; soft: string; back: string }) {
  const player = useAudioPlayer(audio.url, { updateInterval: 200 })
  const status = useAudioPlayerStatus(player)
  const [started, setStarted] = useState(false)
  // Pressing play made this player: it starts as soon as the sound is there.
  if (!started && status.isLoaded) {
    setStarted(true)
    player.play()
  }
  const length = status.duration || audio.seconds || 0
  const done = length ? Math.min(1, status.currentTime / length) : 0
  return (
    <Row
      playing={status.playing}
      done={done}
      audio={audio}
      fg={fg}
      soft={soft}
      back={back}
      shown={status.playing || status.currentTime > 0 ? status.currentTime : undefined}
      onPress={() => {
        if (status.playing) return player.pause()
        // Played to its end: start over.
        if (length && status.currentTime >= length - 0.05) void player.seekTo(0)
        player.play()
      }}
    />
  )
}

function Row({ playing, done, audio, fg, soft, back, shown, note, onPress }: { playing: boolean; done: number; audio: ChatFile | undefined; fg: string; soft: string; back: string; shown?: number | undefined; note?: string | undefined; onPress: () => void }) {
  const shape = bars(audio?.waveform)
  const Icon = playing ? Pause : Play
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={playing ? 'Pause voice message' : 'Play voice message'} disabled={!audio} onPress={onPress} hitSlop={8} style={{ width: 36, height: 36, borderRadius: RADIUS.round, backgroundColor: fg, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={16} color={back} fill={back} />
      </Pressable>
      <View style={{ flex: 1, height: 26, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
        {shape.map((h, i) => (
          <View key={i} style={{ flex: 1, height: Math.round(3 + h * 22), borderRadius: 2, backgroundColor: i / shape.length < done ? fg : soft, opacity: i / shape.length < done ? 1 : 0.5 }} />
        ))}
      </View>
      <T v="fine" style={{ color: soft, minWidth: 30, textAlign: 'right' }}>{note || clock(shown ?? audio?.seconds ?? 0)}</T>
    </View>
  )
}

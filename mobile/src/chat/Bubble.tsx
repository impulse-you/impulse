// One thing in the conversation, drawn in the app's own way: Impulse's words in a soft rounded bubble on the left,
// the person's in a dark bubble on the right (the palette's `mine`), with no tail, no ticks and no time on each. Everything Impulse can
// send is drawn: words, pictures, files, a voice message, a place, an email, a call, a link's card, reactions and
// the line a reply quotes.
import type { Rect } from './menu-rules'
import { SHORT_LINES, SHOW_LESS, SHOW_MORE, isLong } from './transcript'
import { alpha, BUBBLE, RADIUS } from '@shared/tokens'
import { memo, useRef, useState, type ReactNode } from 'react'
import Svg, { Circle } from 'react-native-svg'
import { Pressable, View, type HostInstance } from 'react-native'
import { Image } from 'expo-image'
import { FileText, MapPin, Mail, Phone, PhoneMissed, RotateCw } from 'lucide-react-native'
import { bigEmoji, callLabel, fileType, hostOf, isImage, isVideo, mapLink, size as fileSize, type ChatFile, type ChatItem } from '@shared/chat'
import { labelOf } from '@shared/label'
import { F, ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { CardView } from './CardView'
import { ChoiceCard } from './ChoiceCard'
import { TaskCard } from './TaskCard'
import { Rich } from './Rich'
import { VoiceRow } from './VoiceRow'

export interface BubbleProps {
  item: ChatItem
  /** First of a run from one side: a little more room above. */
  first: boolean
  /** In a group, who wrote it (not shown for the person's own, nor in their chat with Impulse). */
  sender?: string | undefined
  /** Who wrote the message this one answers, in words. */
  replyFrom?: string | undefined
  /** Where it was said, when that is not the app: "WhatsApp". */
  label?: string | undefined
  /** Not sent: tapping it tries again. */
  failed?: boolean
  /** How far what is attached has gone up, 0 to 1, while it is going up. */
  progress?: number
  onLink: (url: string) => void
  onImage: (file: ChatFile) => void
  onRetry?: () => void
  /** A long press, with where the message is on the screen. */
  onLongPress?: (item: ChatItem, at: Rect) => void
  /** Only the message's own shape, with nothing round it: the long-press menu draws it over the dimmed chat. */
  bare?: boolean
}

export const Bubble = memo(function Bubble({ item, first, sender, replyFrom, label, failed, progress, onLink, onImage, onRetry, onLongPress, bare }: BubbleProps) {
  const held = useRef<HostInstance>(null)
  const { c, dark } = useTheme()
  // Whether a call's transcript is shown whole, and whether it is long enough to be cut at all.
  const [whole, setWhole] = useState(false)
  const cut = item.kind === 'call' && !!item.call?.transcript && isLong(item.call.transcript)
  const mine = item.from === 'me'
  if (item.kind === 'note') {
    return (
      <T v="fine" tone="faint" style={{ textAlign: 'center', marginTop: 12, marginBottom: 4, paddingHorizontal: 24 }}>
        {item.text}
      </T>
    )
  }
  // A card Impulse placed is drawn in place of its words.
  if (item.card?.kind === 'choice') return <ChoiceCard id={item.card.question} />
  if (item.card?.kind === 'task') return <TaskCard id={item.card.task} />
  if (item.card) return <CardView card={item.card} />
  // A voice message is a light pill with a ring, whoever said it, as in Instinct's app.
  const voice = item.kind === 'voice'
  // One's own message is the palette's `mine`: dark in both themes, never a light bubble in the dark (shared/tokens.ts).
  const bg = voice ? c.surface : mine ? c.mine : c.theirs
  const fg = voice ? c.ink : mine ? c.mineInk : c.ink
  const soft = voice ? c.inkSoft : mine ? alpha(c.mineInk, dark ? 0.65 : 0.72) : c.inkSoft
  const pictures = (item.files ?? []).filter((f) => !f.doc && (isImage(f) || isVideo(f)))
  const documents = (item.files ?? []).filter((f) => f.doc || (!isImage(f) && !isVideo(f)))
  const big = item.kind === 'text' && !item.files?.length && !item.reply && bigEmoji(item.text)

  let body: ReactNode
  if (voice) body = <VoiceRow audio={item.audio} text={item.text} fg={fg} soft={soft} back={bg} sending={item.id.startsWith('p:') && !failed} />
  else if (item.kind === 'location') {
    const at = item.location
    body = (
      <Pressable accessibilityRole="link" disabled={!at} onPress={() => at && onLink(mapLink(at.lat, at.lon))} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <MapPin size={20} color={fg} />
        <View style={{ flexShrink: 1 }}>
          <T style={{ color: fg, fontFamily: F.medium }}>{at?.label ?? 'Location'}</T>
          {at?.address ? <T v="small" style={{ color: soft }}>{at.address}</T> : null}
        </View>
      </Pressable>
    )
  } else if (item.kind === 'call' && item.call) {
    const call = callLabel(item.call)
    const Icon = call.missed ? PhoneMissed : Phone
    body = (
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <Icon size={18} color={call.missed ? c.bad : fg} />
          <View>
            <T style={{ color: fg, fontFamily: F.medium }}>{call.title}</T>
            <T v="small" style={{ color: soft }}>{call.detail}</T>
          </View>
        </View>
        {item.call.transcript ? <Transcript text={item.call.transcript} soft={soft} strong={fg} open={whole} setOpen={setWhole} /> : null}
      </View>
    )
  } else if (item.kind === 'email') {
    body = (
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <Mail size={16} color={soft} />
          <T v="small" style={{ color: soft, flexShrink: 1 }} numberOfLines={1}>{item.email?.who ?? 'Email'}</T>
        </View>
        <T style={{ color: fg, fontFamily: F.medium }}>{item.email?.subject ?? 'Email'}</T>
        {item.text ? <Rich text={item.text} color={fg} linkColor={fg} onLink={onLink} /> : null}
      </View>
    )
  } else {
    body = item.text ? <Rich text={item.text} color={fg} linkColor={fg} onLink={onLink} /> : null
  }

  const card = item.preview && item.preview.title ? item.preview : undefined
  // The message's own shape. The long-press menu draws it again, on its own (`bare`), over the dimmed chat.
  const shape = (
    <>
      {big ? (
        <T style={{ fontSize: 44, lineHeight: 54 }}>{item.text.trim()}</T>
      ) : (
        <View style={[{ backgroundColor: bg, borderRadius: BUBBLE.radius, overflow: 'hidden' }, voice ? ring(c, dark) : null]}>
          {pictures.length ? (
            <View>
              {/* A picture that was not sent is not opened: a tap anywhere on the message tries again. */}
              <Pictures files={pictures} onImage={failed && onRetry ? onRetry : onImage} />
              {typeof progress === 'number' ? <GoingUp done={progress} /> : null}
            </View>
          ) : null}
          {item.reply || body || documents.length || card ? (
            <View style={{ paddingHorizontal: BUBBLE.padX, paddingVertical: BUBBLE.padY, gap: 8 }}>
              {item.reply ? (
                <View style={{ borderLeftWidth: 2, borderLeftColor: soft, paddingLeft: 8 }}>
                  <T v="fine" style={{ color: soft, fontFamily: F.medium }}>{replyFrom ?? 'Message'}</T>
                  <T v="small" style={{ color: soft }} numberOfLines={2}>{item.reply.text}</T>
                </View>
              ) : null}
              {body}
              {documents.map((f, i) => (
                <Pressable key={i} accessibilityRole="link" onPress={() => onLink(f.url)} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                  <FileText size={22} color={fg} />
                  <View style={{ flexShrink: 1 }}>
                    <T style={{ color: fg, fontFamily: F.medium }} numberOfLines={1}>{f.name || 'Document'}</T>
                    <T v="fine" style={{ color: soft }}>{[fileType(f), typeof f.size === 'number' ? fileSize(f.size) : ''].filter(Boolean).join(', ')}</T>
                  </View>
                </Pressable>
              ))}
              {card ? (
                <Pressable accessibilityRole="link" onPress={() => onLink(card.url)} style={[{ borderRadius: BUBBLE.card, overflow: 'hidden', backgroundColor: c.surface }, ring(c, dark)]}>
                  {card.image ? <Image source={{ uri: card.image }} style={{ width: '100%', aspectRatio: 1.91 }} contentFit="cover" /> : null}
                  <View style={{ padding: 12, gap: 2 }}>
                    <T v="small" style={{ fontFamily: F.medium }} numberOfLines={2}>{card.title}</T>
                    {card.description ? <T v="fine" tone="soft" numberOfLines={2}>{card.description}</T> : null}
                    <T v="fine" tone="faint">{card.site || hostOf(card.url)}</T>
                  </View>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      )}
    </>
  )
  if (bare) return shape
  return (
    <View style={{ marginTop: first ? 14 : 6, paddingHorizontal: 12, alignItems: mine ? 'flex-end' : 'flex-start' }}>
      {label ? <T v="fine" tone="faint" style={{ marginBottom: 4, marginHorizontal: 8 }}>{label}</T> : null}
      {sender && first ? <T v="fine" tone="soft" style={{ marginBottom: 4, marginHorizontal: 8, fontFamily: F.medium }}>{sender}</T> : null}
      <Pressable
        ref={held}
        accessibilityLabel={`${mine ? 'You' : (sender ?? 'Impulse')}, ${labelOf(item) || 'message'}`}
        onLongPress={() => held.current?.measureInWindow((x, y, width, height) => onLongPress?.(item, { x, y, width, height }))}
        // A call whose transcript is cut opens it with a tap anywhere on it, not only on Show more (the owner, 2026-12-12).
        onPress={failed ? onRetry : cut ? () => setWhole(!whole) : undefined}
        delayLongPress={280}
        style={{ maxWidth: '84%', opacity: failed ? 0.6 : 1 }}
      >
        {shape}
      </Pressable>
      {item.reactions?.length ? (
        <View style={[{ flexDirection: 'row', gap: 2, marginTop: -8, marginHorizontal: 12, paddingHorizontal: 8, height: 26, alignItems: 'center', borderRadius: RADIUS.round, backgroundColor: c.surface }, ring(c, dark)]}>
          {item.reactions.map((r, i) => <T key={i} v="small">{r.emoji}</T>)}
        </View>
      ) : null}
      {failed ? (
        <Pressable accessibilityRole="button" onPress={onRetry} hitSlop={8} style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 8, marginHorizontal: 8 }}>
          <RotateCw size={13} color={c.bad} />
          <T v="fine" tone="bad">Not sent. Tap to try again.</T>
        </Pressable>
      ) : null}
    </View>
  )
})

/** One picture fills the bubble at its own shape; several sit in a grid of two across. */
/** Over pictures that are still going up: a ring that fills as they do. */
function GoingUp({ done }: { done: number }) {
  const r = 15
  const round = 2 * Math.PI * r
  return (
    <View pointerEvents="none" accessibilityLabel="Sending" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.18)' }}>
      <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' }}>
        <Svg width={36} height={36} viewBox="0 0 36 36">
          <Circle cx={18} cy={18} r={r} stroke="rgba(255,255,255,0.3)" strokeWidth={3} fill="none" />
          <Circle cx={18} cy={18} r={r} stroke="#fff" strokeWidth={3} fill="none" strokeLinecap="round" strokeDasharray={`${round} ${round}`} strokeDashoffset={round * (1 - Math.max(0.04, Math.min(1, done)))} transform="rotate(-90 18 18)" />
        </Svg>
      </View>
    </View>
  )
}

function Pictures({ files, onImage }: { files: ChatFile[]; onImage: (f: ChatFile) => void }) {
  const one = files.length === 1
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 2, width: 260 }}>
      {files.map((f, i) => {
        const ratio = one && f.w && f.h ? Math.min(1.8, Math.max(0.6, f.w / f.h)) : 1
        return (
          <Pressable key={i} accessibilityRole="imagebutton" accessibilityLabel={isVideo(f) ? 'Video' : 'Photo'} onPress={() => onImage(f)} style={{ width: one ? 260 : 129 }}>
            <Image source={{ uri: isVideo(f) ? (f.poster ?? f.url) : f.url }} placeholder={f.thumb ? { uri: f.thumb } : null} style={{ width: '100%', aspectRatio: ratio }} contentFit="cover" transition={120} />
          </Pressable>
        )
      })}
    </View>
  )
}

/** What was said on a call: its first lines, and the rest on a tap (chat/transcript.ts). */
/** What was said on a call: its first lines, and the rest a tap away. The bubble holds whether it is open, so a tap anywhere on it opens it. */
function Transcript({ text, soft, strong, open, setOpen }: { text: string; soft: string; strong: string; open: boolean; setOpen: (open: boolean) => void }) {
  const long = isLong(text)
  return (
    <View style={{ gap: 4 }}>
      <T v="small" style={{ color: soft }} numberOfLines={long && !open ? SHORT_LINES : undefined}>{text}</T>
      {long ? (
        <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} hitSlop={8} style={{ alignSelf: 'flex-start' }}>
          <T v="small" style={{ color: strong, fontFamily: F.medium }}>{open ? SHOW_LESS : SHOW_MORE}</T>
        </Pressable>
      ) : null}
    </View>
  )
}

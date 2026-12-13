// What a long press on a message opens, as Instinct's app has it (the owner's recording, 2026-12-12): the chat dims,
// the message stays where it was pressed, a pill of reactions sits just above it and a small card of choices just
// below it, both lined up with the message's own side. "+" at the end of the pill opens more reactions in place of
// the choices. A tap on the dim, or Back, closes it. Where each piece goes is worked out in menu-rules.ts.
import { useEffect, useState, type ReactNode } from 'react'
import { Modal, Pressable, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Haptics from 'expo-haptics'
import { Copy, Plus, Reply, Share } from 'lucide-react-native'
import { alpha, RADIUS, TYPE } from '@shared/tokens'
import { dayLabel, timeLabel, type ChatItem } from '@shared/chat'
import { ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { MORE, MORE_PER_ROW, QUICK, actionsFor, alignTo, placeMenu, type Rect, type Where } from './menu-rules'

/** Sizes of the pieces, in points, for placing them before they are drawn. */
const SLOT = 40
const PILL_PAD = 6
const PILL = SLOT + 2 * PILL_PAD
const PILL_WIDTH = (QUICK.length + 1) * SLOT + 2 * PILL_PAD
const ROW = 48
const CARD_WIDTH = 232
const TIME_ROW = 30
const GAP = 8
const GRID_PAD = 10

export function MessageMenu({ item, at, bubble, where = 'chat', onClose, onReact, onReply, onCopy, onShare }: {
  item: ChatItem | undefined
  /** Where the message is shown, which decides what Reply does or whether it is offered. */
  where?: Where
  /** Where the message is on the screen, as it was pressed. */
  at: Rect | undefined
  /** The message itself, drawn again over the dim. */
  bubble: ReactNode
  onClose: () => void
  onReact: (emoji: string) => void
  onReply: () => void
  onCopy: () => void
  onShare: () => void
}) {
  const { c, dark } = useTheme()
  const insets = useSafeAreaInsets()
  const screen = useWindowDimensions()
  const [more, setMore] = useState(false)
  const can = item ? actionsFor(item, where) : undefined
  const open = !!item && !!can && !!at
  // A light tap of the phone as the menu opens, as a messenger gives.
  useEffect(() => {
    setMore(false)
    if (open) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined)
  }, [open, item?.id])
  if (!item || !can || !at) return <Modal visible={false} transparent onRequestClose={onClose} />

  const mine = item.from === 'me'
  const mineNow = item.reactions?.find((r) => r.from === 'me')?.emoji
  const choices = [can.reply, can.copy, can.share].filter(Boolean).length
  const card = more ? Math.ceil(MORE.length / MORE_PER_ROW) * SLOT + 2 * GRID_PAD + 2 : choices * ROW + TIME_ROW + 8
  // The grid is exactly its rows' width, and the card round it adds its padding and its hairline on each side.
  const cardWidth = more ? MORE_PER_ROW * SLOT + 2 * GRID_PAD + 2 : CARD_WIDTH
  const place = placeMenu({ at, height: screen.height, top: insets.top, bottom: insets.bottom, pill: can.react ? PILL : 0, card, gap: GAP })
  const react = (e: string) => onReact(mineNow === e ? '' : e)

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: alpha(dark ? '#000000' : c.ink, dark ? 0.55 : 0.3) }}>
        {/* The message, where it was, above the dim. A message taller than the room left is cut at its foot. */}
        <View pointerEvents="none" style={{ position: 'absolute', left: at.x, top: place.y, width: at.width, height: place.shownHeight, overflow: 'hidden', borderRadius: 22 }}>
          {bubble}
        </View>

        {can.react ? (
          <Pressable onPress={() => undefined} style={[{ position: 'absolute', top: place.pillY, left: alignTo(at, mine, PILL_WIDTH, screen.width), height: PILL, borderRadius: PILL / 2, paddingHorizontal: PILL_PAD, flexDirection: 'row', alignItems: 'center', backgroundColor: c.surface }, ring(c, dark)]}>
            {QUICK.map((e) => (
              <Pressable key={e} accessibilityRole="button" accessibilityLabel={mineNow === e ? `Take back ${e}` : `React ${e}`} onPress={() => react(e)} style={{ width: SLOT, height: SLOT, borderRadius: SLOT / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: mineNow === e ? c.mist : 'transparent' }}>
                <T style={{ fontSize: TYPE.heading.size, lineHeight: 31 }}>{e}</T>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" accessibilityLabel={more ? 'Fewer reactions' : 'More reactions'} onPress={() => setMore(!more)} style={{ width: SLOT, height: SLOT, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ width: 32, height: 32, borderRadius: RADIUS.round, alignItems: 'center', justifyContent: 'center', backgroundColor: c.mist }}>
                <Plus size={18} color={c.inkSoft} style={{ transform: [{ rotate: more ? '45deg' : '0deg' }] }} />
              </View>
            </Pressable>
          </Pressable>
        ) : null}

        <Pressable onPress={() => undefined} style={[{ position: 'absolute', top: place.cardY, left: alignTo(at, mine, cardWidth, screen.width), width: cardWidth, borderRadius: 22, backgroundColor: c.surface, overflow: 'hidden' }, ring(c, dark)]}>
          {more ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: MORE_PER_ROW * SLOT, margin: GRID_PAD }}>
              {MORE.map((e) => (
                <Pressable key={e} accessibilityRole="button" accessibilityLabel={mineNow === e ? `Take back ${e}` : `React ${e}`} onPress={() => react(e)} style={{ width: SLOT, height: SLOT, borderRadius: SLOT / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: mineNow === e ? c.mist : 'transparent' }}>
                  <T style={{ fontSize: TYPE.heading.size, lineHeight: 30 }}>{e}</T>
                </Pressable>
              ))}
            </View>
          ) : (
            <View style={{ paddingTop: 4 }}>
              {can.reply ? <Choice icon={<Reply size={20} color={c.ink} />} label="Reply" onPress={onReply} /> : null}
              {can.copy ? <Choice icon={<Copy size={20} color={c.ink} />} label="Copy" onPress={onCopy} /> : null}
              {can.share ? <Choice icon={<Share size={20} color={c.ink} />} label="Share" onPress={onShare} /> : null}
              {/* When it was said: a message in the chat shows no time of its own. */}
              <T v="fine" tone="faint" style={{ height: TIME_ROW, paddingHorizontal: 20, paddingTop: 8 }}>{`${dayLabel(item.at)}, ${timeLabel(item.at).toLowerCase()}`}</T>
            </View>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  )
}

function Choice({ icon, label, onPress }: { icon: ReactNode; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, height: ROW, paddingHorizontal: 20, opacity: pressed ? 0.6 : 1 })}>
      {icon}
      <T style={{ fontSize: 17 }}>{label}</T>
    </Pressable>
  )
}

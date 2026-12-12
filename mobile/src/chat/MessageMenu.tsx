// What a long press on a message opens: the day and time it was said (a bubble shows neither), six quick
// reactions, and Reply and Copy. A sheet from the bottom, closed by a tap outside it or by Back.
import { Modal, Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Copy, Reply } from 'lucide-react-native'
import { dayLabel, timeLabel, type ChatItem } from '@shared/chat'
import { ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { actionsFor, QUICK } from './menu-rules'

export function MessageMenu({ item, onClose, onReact, onReply, onCopy }: { item: ChatItem | undefined; onClose: () => void; onReact: (emoji: string) => void; onReply: () => void; onCopy: () => void }) {
  const { c, dark } = useTheme()
  const insets = useSafeAreaInsets()
  const can = item ? actionsFor(item) : undefined
  const mine = item?.reactions?.find((r) => r.from === 'me')?.emoji
  return (
    <Modal visible={!!item && !!can} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.28)', justifyContent: 'flex-end' }}>
        {item && can ? (
          <Pressable onPress={() => undefined} style={[{ backgroundColor: c.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: 18, paddingHorizontal: 16, paddingBottom: insets.bottom + 16, gap: 14 }, ring(c, dark)]}>
            <T v="fine" tone="faint" style={{ textAlign: 'center' }}>{`${dayLabel(item.at)}, ${timeLabel(item.at).toLowerCase()}`}</T>
            {can.react ? (
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 4 }}>
                {QUICK.map((e) => (
                  <Pressable key={e} accessibilityRole="button" accessibilityLabel={mine === e ? `Take back ${e}` : `React ${e}`} onPress={() => onReact(mine === e ? '' : e)} style={{ width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: mine === e ? c.mist : 'transparent' }}>
                    <T style={{ fontSize: 26, lineHeight: 32 }}>{e}</T>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <View style={{ borderRadius: 18, backgroundColor: c.mist, overflow: 'hidden' }}>
              {can.reply ? <Choice icon={<Reply size={20} color={c.ink} />} label="Reply" onPress={onReply} /> : null}
              {can.copy ? <Choice icon={<Copy size={20} color={c.ink} />} label="Copy" onPress={onCopy} /> : null}
            </View>
          </Pressable>
        ) : null}
      </Pressable>
    </Modal>
  )
}

function Choice({ icon, label, onPress }: { icon: React.ReactNode; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54, paddingHorizontal: 18, opacity: pressed ? 0.6 : 1 })}>
      {icon}
      <T>{label}</T>
    </Pressable>
  )
}

// The plus button's menu: a small card just above the button, as in Instinct's app, with the four things that can
// go into a message. A tap outside it closes it, and so does Android's Back.
import { Modal, Pressable, View } from 'react-native'
import { Camera, Folder, Images, Mic } from 'lucide-react-native'
import { ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { RADIUS } from '@shared/tokens'

export type Attach = 'camera' | 'library' | 'files' | 'voice'

/** The menu's lines, in the order they are drawn. A chat that takes no voice notes has no last line. */
export const ATTACH: Array<{ what: Attach; label: string }> = [
  { what: 'camera', label: 'Camera' },
  { what: 'library', label: 'Photo library' },
  { what: 'files', label: 'Files' },
  { what: 'voice', label: 'Voice note' },
]

const ICONS = { camera: Camera, library: Images, files: Folder, voice: Mic }

export function AttachMenu({ at, voice, onClose, onPick }: { /** Where the plus button is: the card's left edge, and how far its foot is from the foot of the screen. */ at: { left: number; bottom: number } | undefined; voice: boolean; onClose: () => void; onPick: (what: Attach) => void }) {
  const { c, dark } = useTheme()
  return (
    <Modal visible={!!at} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityRole="button" accessibilityLabel="Close the menu" onPress={onClose} style={{ flex: 1 }}>
        {at ? (
          <View style={[{ position: 'absolute', left: at.left, bottom: at.bottom, minWidth: 210, borderRadius: RADIUS.surface, backgroundColor: c.surface, paddingVertical: 8 }, ring(c, dark)]}>
            {ATTACH.filter((a) => voice || a.what !== 'voice').map((a) => {
              const Icon = ICONS[a.what]
              return (
                <Pressable key={a.what} accessibilityRole="button" accessibilityLabel={a.label} onPress={() => onPick(a.what)} style={({ pressed }) => ({ height: 50, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, backgroundColor: pressed ? c.mist : 'transparent' })}>
                  <Icon size={20} color={c.ink} />
                  <T>{a.label}</T>
                </Pressable>
              )
            })}
          </View>
        ) : null}
      </Pressable>
    </Modal>
  )
}

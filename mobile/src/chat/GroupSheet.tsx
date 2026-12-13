// What a person can do with a group they are in: see who is in it, share its invite link, and exit it. Exiting
// alone deletes the group, and the question before says so (shared/groups.ts).
import { useState } from 'react'
import { Modal, Pressable, Share, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Link as LinkIcon, LogOut } from 'lucide-react-native'
import { exitWords } from '@shared/groups'
import { api } from '../lib/api'
import { F, ring, useTheme } from '../theme'
import { Confirm } from '../ui/Confirm'
import { T } from '../ui/kit'
import { Card, Row } from '../ui/rows'
import { RADIUS } from '@shared/tokens'

export interface GroupInfo { title: string; members?: Array<{ id: string; name: string }>; invite?: string }

export function GroupSheet({ open, thread, info, onClose, onLeft }: { open: boolean; thread: string; info: GroupInfo | undefined; onClose: () => void; /** They are no longer in it. */ onLeft: () => void }) {
  const { c, dark } = useTheme()
  const insets = useSafeAreaInsets()
  const [asking, setAsking] = useState(false)
  const name = info?.title ?? 'Group'
  const members = info?.members ?? []
  const alone = members.length <= 1
  const words = exitWords(name, alone)
  return (
    <>
      <Modal visible={open && !asking} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' }}>
          <Pressable accessibilityRole="none" onPress={() => undefined} style={[{ borderTopLeftRadius: RADIUS.surface, borderTopRightRadius: RADIUS.surface, backgroundColor: c.paper, paddingHorizontal: 16, paddingTop: 20, paddingBottom: insets.bottom + 16, gap: 16 }, ring(c, dark)]}>
            <View style={{ paddingHorizontal: 8, gap: 4 }}>
              <T v="title" accessibilityRole="header" numberOfLines={2}>{name}</T>
              <T tone="soft">{members.length === 1 ? 'Only you are in this group so far.' : `${members.length} people are in this group.`}</T>
              {members.length > 1 ? <T v="small" tone="soft" numberOfLines={3} style={{ fontFamily: F.medium }}>{members.map((m) => m.name).join(', ')}</T> : null}
            </View>
            <Card>
              {info?.invite ? (
                <Row icon={<LinkIcon size={20} color={c.ink} />} label="Share invite link" sub="Anyone with the link can join." onPress={() => void Share.share({ message: info.invite! }).catch(() => undefined)} />
              ) : null}
              <Row icon={<LogOut size={20} color={c.bad} />} label={words.button} danger onPress={() => setAsking(true)} />
            </Card>
          </Pressable>
        </Pressable>
      </Modal>
      <Confirm
        open={open && asking}
        title={words.title}
        text={words.text}
        action={words.button}
        danger
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          await api('/chat/leave', { thread })
          setAsking(false)
          onLeft()
        }}
      />
    </>
  )
}

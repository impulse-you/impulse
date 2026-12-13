// Making a group chat: a name, and it is made. The person is taken into it, where its invite link is.
import { useState } from 'react'
import { Modal, Pressable, View } from 'react-native'
import { GROUP_NAME_MAX, groupName } from '@shared/groups'
import { api, reason } from '../lib/api'
import { ring, useTheme } from '../theme'
import { Button, ErrorLine, Field, T } from '../ui/kit'
import { RADIUS } from '@shared/tokens'

export function NewGroup({ open, onClose, onMade }: { open: boolean; onClose: () => void; /** The new group's id. */ onMade: (id: string) => void }) {
  const { c, dark } = useTheme()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const close = () => {
    setName('')
    setError(undefined)
    onClose()
  }
  const make = async () => {
    const tidy = groupName(name)
    if (!tidy) return setError('Give the group a name.')
    setBusy(true)
    setError(undefined)
    try {
      const g = await api<{ id: string }>('/chat/groups', { name: tidy })
      setName('')
      onMade(g.id)
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 24 }}>
        <Pressable accessibilityRole="none" onPress={() => undefined} style={[{ borderRadius: RADIUS.surface, backgroundColor: c.surface, padding: 20, gap: 16 }, ring(c, dark)]}>
          <T v="title" accessibilityRole="header">New group</T>
          <T tone="soft">Name the group. Once it is made you can invite people with its link, and Impulse is in it with you.</T>
          <Field value={name} onChangeText={setName} placeholder="Group name" autoFocus maxLength={GROUP_NAME_MAX} returnKeyType="done" onSubmitEditing={() => void make()} accessibilityLabel="Group name" />
          <ErrorLine>{error}</ErrorLine>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}><Button label="Cancel" kind="outline" onPress={close} /></View>
            <View style={{ flex: 1 }}><Button label="Create group" busy={busy} disabled={!groupName(name)} onPress={() => void make()} /></View>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  )
}

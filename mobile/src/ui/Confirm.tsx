// A question before something that cannot be taken back: what will happen, in a sentence, with the way out on the
// left and the action on the right. For the gravest (deleting the account) a word has to be typed first.
import { useState } from 'react'
import { Modal, Pressable, View } from 'react-native'
import { ring, useTheme } from '../theme'
import { Button, ErrorLine, Field, T } from './kit'
import { RADIUS } from '@shared/tokens'

export interface ConfirmProps {
  open: boolean
  title: string
  text: string
  /** The words on the action. */
  action: string
  /** A word that must be typed before the action can be pressed. */
  typed?: string
  danger?: boolean
  onClose: () => void
  /** Does it. An error it throws is shown, and the question stays open. */
  onConfirm: () => Promise<void>
}

export function Confirm({ open, title, text, action, typed, danger, onClose, onConfirm }: ConfirmProps) {
  const { c, dark } = useTheme()
  const [word, setWord] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const close = () => {
    setWord('')
    setError(undefined)
    onClose()
  }
  const go = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await onConfirm()
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Please try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityLabel="Close" onPress={busy ? undefined : close} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.32)', justifyContent: 'center', padding: 24 }}>
        <Pressable onPress={() => undefined} style={[{ borderRadius: RADIUS.surface, backgroundColor: c.surface, padding: 24, gap: 12 }, ring(c, dark)]}>
          <T v="heading" accessibilityRole="header">{title}</T>
          <T tone="soft">{text}</T>
          {typed ? <Field value={word} onChangeText={setWord} placeholder={`Type ${typed} to confirm`} autoCapitalize="characters" autoCorrect={false} accessibilityLabel={`Type ${typed} to confirm`} /> : null}
          <ErrorLine>{error}</ErrorLine>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 12, marginTop: 8 }}>
            <Button label="Cancel" kind="outline" size="md" disabled={busy} onPress={close} />
            <Button label={action} kind={danger ? 'danger' : 'ink'} size="md" busy={busy} disabled={!!typed && word.trim() !== typed} onPress={() => void go()} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  )
}

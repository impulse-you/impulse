// Where the person writes: one rounded bar floating at the bottom, with the field and a round ink button that
// sends once there is something to send. What is typed is kept on the phone for this chat, so leaving the app
// mid-sentence does not lose it. Attaching files is not offered yet (issue #348): there is no button for it.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { ArrowUp } from 'lucide-react-native'
import { kept, PERSON } from '../lib/store'
import { F, ring, useTheme } from '../theme'

/** The longest message the server takes (src/web/chat.ts). */
export const MAX_TEXT = 4000

export function Composer({ thread, onSend, extra, above }: { thread: string; onSend: (text: string) => void; /** What sits where Send does while nothing is typed (the mic). */ extra?: ReactNode; /** A bar above the field (the message being replied to). */ above?: ReactNode }) {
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
  const ready = text.trim().length > 0
  const send = () => {
    const say = text.trim()
    if (!say) return
    onSend(say)
    setText('')
  }
  return (
    <View style={[{ marginHorizontal: 12, marginBottom: 8, borderRadius: 28, backgroundColor: c.surface }, ring(c, dark)]}>
      {above}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', minHeight: 56, paddingLeft: 20, paddingRight: 8 }}>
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
        <View style={{ height: 56, justifyContent: 'center' }}>
          {ready || !extra ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Send" disabled={!ready} onPress={send} hitSlop={6} style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center', opacity: !ready ? 0.3 : pressed ? 0.8 : 1 })}>
              <ArrowUp size={20} color={c.paper} strokeWidth={2.5} />
            </Pressable>
          ) : (
            extra
          )}
        </View>
      </View>
    </View>
  )
}

// Whether the keyboard is up, for the screens that keep a field at the foot of the screen (the chat, the search
// pane): they leave room for the phone's home bar only while it is down (chat/foot.ts).
import { useEffect, useState } from 'react'
import { Keyboard, Platform } from 'react-native'
import { keyboardEvents } from '../chat/foot'

export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(() => Keyboard.isVisible())
  useEffect(() => {
    const events = keyboardEvents(Platform.OS)
    const shown = Keyboard.addListener(events.up, () => setUp(true))
    const hidden = Keyboard.addListener(events.down, () => setUp(false))
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [])
  return up
}

// Home: the person's one conversation with Impulse. Search is on the left, Settings behind Impulse's picture in
// the middle, the people they trust on the right.
import { useEffect } from 'react'
import { AppState } from 'react-native'
import { router } from 'expo-router'
import { Search, Users } from 'lucide-react-native'
import { Conversation } from '@/chat/Conversation'
import { ImpulseButton, TOP, TopBar } from '@/chat/TopBar'
import { clearShown, listen, onOpen, setUp } from '@/lib/notify'
import { api } from '@/lib/api'
import { kept } from '@/lib/store'
import { INCOMING } from '@/lib/links'
import { Round } from '@/ui/kit'
import { useTheme } from '@/theme'

/**
 * A code from someone's Impulse that arrived by a tapped link goes into the chat, as if it had been pasted. Opening
 * and coming back can both look at once, so the message's id is made from the code: the chat keeps one message per id.
 */
async function takeIncoming() {
  const code = await kept.get<string>(INCOMING)
  if (!code) return
  await api('/chat/send', { id: `link-${code.slice(-48)}`, text: code })
  await kept.remove(INCOMING)
}

export default function Home() {
  const { c } = useTheme()
  // Notifications: asked for once on arriving here, kept fresh after, and a tap on one opens its chat. What is on
  // the lock screen is cleared whenever the person is looking at the chat.
  useEffect(() => {
    setUp()
    // Notifications are asked for once, and a code that arrived by a tapped link is given to the chat.
    void onOpen().catch(() => undefined)
    void takeIncoming().catch(() => undefined)
    clearShown()
    const stop = listen()
    const sub = AppState.addEventListener('change', (now) => {
      if (now !== 'active') return
      clearShown()
      void takeIncoming().catch(() => undefined)
    })
    return () => {
      stop()
      sub.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <Conversation
      thread="impulse"
      topHeight={TOP}
      top={({ busy }) => (
        <>
        <TopBar
          left={
            <Round label="Search" onPress={() => router.push('/search')}>
              <Search size={20} color={c.ink} />
            </Round>
          }
          middle={<ImpulseButton busy={busy} onPress={() => router.push('/settings')} />}
          right={
            <Round label="Trusted people" onPress={() => router.push('/people')}>
              <Users size={20} color={c.ink} />
            </Round>
          }
        />
        </>
      )}
    />
  )
}

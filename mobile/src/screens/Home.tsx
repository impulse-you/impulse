// Home: the person's one conversation with Impulse. Search is on the left, Settings behind Impulse's picture in
// the middle, and on the right a call to Impulse's own number, through the phone. The people they trust are in
// Settings (the owner's choice, 2026-12-12: Instinct's app keeps them here).
import { useEffect } from 'react'
import { AppState, Linking } from 'react-native'
import { router } from 'expo-router'
import { Phone, Search } from 'lucide-react-native'
import { Conversation } from '@/chat/Conversation'
import { ImpulseButton, TOP, TopBar } from '@/chat/TopBar'
import { syncIfDue } from '@/lib/contacts'
import { clearShown, listen, notifyState, onOpen, setUp } from '@/lib/notify'
import { api } from '@/lib/api'
import { callOf } from '@/lib/lines'
import { kept, PERSON } from '@/lib/store'
import { useSession } from '@/lib/session'
import { Round } from '@/ui/kit'
import { useTheme } from '@/theme'

/** Tells Impulse the app is open, until it has heard. The server welcomes a person once (src/web/appopened.ts). */
async function sayOpened() {
  const key = `${PERSON}app-opened`
  if (await kept.get<boolean>(key)) return
  const state = await notifyState()
  await api('/me/app-opened', { notifications: state === 'on' ? 'on' : state === 'unavailable' ? 'unavailable' : 'off' })
  await kept.set(key, true)
}

export default function Home() {
  const { c } = useTheme()
  const { me } = useSession()
  const country = me?.user.country ?? 'US'
  const call = callOf(me?.numbers)
  // Notifications: asked for once on arriving here, kept fresh after, and a tap on one opens its chat. What is on
  // the lock screen is cleared whenever the person is looking at the chat.
  useEffect(() => {
    setUp()
    // Once notifications are settled either way, Impulse is told the app is open, and the first time it welcomes
    // them here, saying whether it can reach them with the app closed.
    void onOpen().catch(() => undefined).then(() => sayOpened()).catch(() => undefined)
    clearShown()
    // The phone's contacts, for someone who connected them: sent again once a week, so the list stays the phone's own.
    void syncIfDue(country).catch(() => undefined)
    const stop = listen()
    const sub = AppState.addEventListener('change', (now) => (now === 'active' ? clearShown() : undefined))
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
        <TopBar
          left={
            <Round label="Search" onPress={() => router.push('/search')}>
              <Search size={20} color={c.ink} />
            </Round>
          }
          middle={<ImpulseButton busy={busy} onPress={() => router.push('/settings')} />}
          right={
            // With no number to call, nothing is offered.
            call ? (
              <Round label="Call Impulse" onPress={() => void Linking.openURL(call).catch(() => undefined)}>
                <Phone size={20} color={c.ink} />
              </Round>
            ) : undefined
          }
        />
      )}
    />
  )
}

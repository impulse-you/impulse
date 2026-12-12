// One thread of the person's chat with Impulse, as in Instinct's app, opened as soon as a message is swiped: only its
// messages, with search at the top left, a speech bubble in the middle (the pen writing while Impulse works), and a
// cross at the right that closes it. Everything sent here stays in the thread, and Impulse answers in it. Back closes
// it too.
import { router, useLocalSearchParams } from 'expo-router'
import { Search, X } from 'lucide-react-native'
import { Conversation } from '@/chat/Conversation'
import { ThreadButton, TOP, TopBar } from '@/chat/TopBar'
import { TOPIC_WORDS } from '@shared/chat'
import { Round } from '@/ui/kit'
import { useTheme } from '@/theme'

const close = () => (router.canGoBack() ? router.back() : router.replace('/'))

export default function Topic() {
  const { c } = useTheme()
  // "new" with `on`: a thread not made yet, started by a swipe or Reply on that message; `reply`: open the keyboard.
  const { id, on, reply } = useLocalSearchParams<{ id: string; on?: string; reply?: string }>()
  const made = id !== 'new'
  return (
    <Conversation
      thread="impulse"
      // Once its first message has made the thread, this screen becomes it, without a new step in the history.
      topic={{ id: made ? id : undefined, on: made ? undefined : on, onClose: close, onMade: (madeId) => router.setParams({ id: madeId, on: undefined }), focus: !!reply }}
      topHeight={TOP}
      top={({ busy }) => (
        <TopBar
          left={
            <Round label="Search" onPress={() => router.push('/search')}>
              <Search size={20} color={c.ink} />
            </Round>
          }
          middle={<ThreadButton busy={busy} onPress={() => router.push('/settings')} />}
          right={
            <Round label={TOPIC_WORDS.close} onPress={close}>
              <X size={20} color={c.ink} />
            </Round>
          }
        />
      )}
    />
  )
}

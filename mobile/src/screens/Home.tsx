// Home: the person's one conversation with Impulse. Search is on the left, Settings behind Impulse's picture in
// the middle, the people they trust on the right.
import { router } from 'expo-router'
import { Search, Users } from 'lucide-react-native'
import { Conversation } from '@/chat/Conversation'
import { ImpulseButton, TOP, TopBar } from '@/chat/TopBar'
import { Round } from '@/ui/kit'
import { useTheme } from '@/theme'

export default function Home() {
  const { c } = useTheme()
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
            <Round label="Trusted people" onPress={() => router.push('/people')}>
              <Users size={20} color={c.ink} />
            </Round>
          }
        />
      )}
    />
  )
}

// A group's conversation: the same screen as the chat with Impulse, with a way back and the group's name.
import { router, useLocalSearchParams } from 'expo-router'
import { View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { Conversation } from '@/chat/Conversation'
import { TOP, TopBar } from '@/chat/TopBar'
import { Round, T } from '@/ui/kit'
import { F, ring, useTheme } from '@/theme'

export default function Group() {
  const { c, dark } = useTheme()
  const { id } = useLocalSearchParams<{ id: string }>()
  return (
    <Conversation
      thread={id}
      topHeight={TOP}
      top={({ title }) => (
        <TopBar
          left={
            <Round label="Back" onPress={() => router.back()}>
              <ChevronLeft size={22} color={c.ink} />
            </Round>
          }
          middle={
            <View style={[{ height: 44, maxWidth: 220, paddingHorizontal: 18, borderRadius: 22, backgroundColor: c.surface, justifyContent: 'center' }, ring(c, dark)]}>
              <T numberOfLines={1} style={{ fontFamily: F.medium }}>{title ?? 'Group'}</T>
            </View>
          }
        />
      )}
    />
  )
}

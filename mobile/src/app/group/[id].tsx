// A group's conversation: the same screen as the chat with Impulse, with a way back, the group's name, and at the
// right what can be done with the group: who is in it, its invite link, and exiting it.
import { useState } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Ellipsis } from 'lucide-react-native'
import { Conversation } from '@/chat/Conversation'
import { GroupSheet } from '@/chat/GroupSheet'
import { TOP, TopBar } from '@/chat/TopBar'
import { Round, T } from '@/ui/kit'
import { F, ring, useTheme } from '@/theme'

export default function Group() {
  const { c, dark } = useTheme()
  const qc = useQueryClient()
  const { id } = useLocalSearchParams<{ id: string }>()
  const [options, setOptions] = useState(false)
  return (
    <Conversation
      thread={id}
      topHeight={TOP}
      top={({ title, info }) => (
        <>
          <TopBar
            left={
              <Round label="Back" onPress={() => router.back()}>
                <ChevronLeft size={22} color={c.ink} />
              </Round>
            }
            middle={
              <View style={[{ height: 44, maxWidth: 200, paddingHorizontal: 18, borderRadius: 22, backgroundColor: c.surface, justifyContent: 'center' }, ring(c, dark)]}>
                <T numberOfLines={1} style={{ fontFamily: F.medium }}>{title ?? 'Group'}</T>
              </View>
            }
            right={
              <Round label="Group options" onPress={() => setOptions(true)}>
                <Ellipsis size={20} color={c.ink} />
              </Round>
            }
          />
          <GroupSheet
            open={options}
            thread={id}
            info={info ? { title: info.title, ...(info.members ? { members: info.members } : {}), ...(info.invite ? { invite: info.invite } : {}) } : undefined}
            onClose={() => setOptions(false)}
            onLeft={() => {
              setOptions(false)
              // It is gone from their list, and they are back in their own chat.
              void qc.invalidateQueries({ queryKey: ['chats'] })
              router.dismissTo('/')
            }}
          />
        </>
      )}
    />
  )
}

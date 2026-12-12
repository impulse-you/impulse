// The pane that slides in from the left of the chat: the person's conversations (the threads Impulse has named), their
// group chats, and a search over everything said with Impulse and in those groups. The field sits at the bottom, by the thumb, with the way out beside it.
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { NewGroup } from '@/chat/NewGroup'
import { useEffect, useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import { router } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageSquare, MessagesSquare, Search as SearchIcon, Users, X, Plus } from 'lucide-react-native'
import { dayLabel, TOPIC_WORDS } from '@shared/chat'
import { openTopic } from '@/chat/Conversation'
import { api } from '@/lib/api'
import { Field, Round, Screen, T } from '@/ui/kit'
import { F, useTheme } from '@/theme'

interface Chat { id: string; name: string; isGroup: boolean; last?: { text: string; at: string }; unread: number }
interface Topic { id: string; name: string; count: number; at: string }
interface Hit { id: string; at: string; from: string; text: string; thread: string; chat: string }

/** The chat a row belongs to: the one with Impulse is home, a group is its own screen. */
const openThread = (thread: string) => (thread === 'impulse' ? router.dismissTo('/') : router.push({ pathname: '/group/[id]', params: { id: thread } }))

export default function Search() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setAsked(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const chats = useQuery({ queryKey: ['chats'], queryFn: () => api<{ chats: Chat[] }>('/chats') })
  const hits = useQuery({ queryKey: ['chat-search', asked], queryFn: () => api<{ items: Hit[] }>(`/chat/search?q=${encodeURIComponent(asked)}`), enabled: asked.length >= 2 })
  const groups = (chats.data?.chats ?? []).filter((x) => x.isGroup)
  const topics = useQuery({ queryKey: ['topics'], queryFn: () => api<{ topics: Topic[] }>('/topics') })
  const searching = asked.length >= 2
  const [making, setMaking] = useState(false)
  const qc = useQueryClient()

  return (
    <Screen edges={['top']}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-insets.bottom} style={{ flex: 1 }}>
        <T accessibilityRole="header" style={{ fontFamily: F.serif, fontSize: 30, lineHeight: 36, paddingHorizontal: 22, paddingTop: 14, paddingBottom: 10 }}>Impulse</T>
        {searching ? (
          <FlatList
            data={hits.data?.items ?? []}
            keyExtractor={(h) => h.id}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 12, flexGrow: 1 }}
            ListEmptyComponent={hits.isFetching ? undefined : <Empty icon={<SearchIcon size={26} color={c.inkFaint} />} text={hits.isError ? 'Search could not be reached. Check your connection.' : 'Nothing found for that.'} />}
            renderItem={({ item: h }) => (
              <Pressable accessibilityRole="button" onPress={() => openThread(h.thread)} style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 12, borderRadius: 16, backgroundColor: pressed ? c.mist : 'transparent', gap: 2 })}>
                <T v="fine" tone="faint">{`${h.chat}, ${dayLabel(h.at)}`}</T>
                <T numberOfLines={3}>{h.text}</T>
              </Pressable>
            )}
          />
        ) : (
          <FlatList
            data={groups}
            keyExtractor={(g) => g.id}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              <>
              <T accessibilityRole="header" v="fine" tone="faint" style={{ fontFamily: F.semi, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 6 }}>{TOPIC_WORDS.conversations}</T>
              {(topics.data?.topics ?? []).length ? (
                topics.data!.topics.map((t) => (
                  <Pressable key={t.id} accessibilityRole="button" onPress={() => openTopic(t.id)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 16, backgroundColor: pressed ? c.mist : 'transparent' })}>
                    <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.mist, alignItems: 'center', justifyContent: 'center' }}>
                      <MessagesSquare size={20} color={c.inkSoft} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <T style={{ fontFamily: F.medium }} numberOfLines={1}>{t.name}</T>
                      <T v="small" tone="soft" numberOfLines={1}>{`${t.count} messages, ${dayLabel(t.at)}`}</T>
                    </View>
                  </Pressable>
                ))
              ) : topics.isLoading ? null : (
                <View style={{ paddingHorizontal: 12, paddingBottom: 10, gap: 2 }}>
                  <T tone="soft">{TOPIC_WORDS.none}</T>
                  <T v="small" tone="faint">{TOPIC_WORDS.noneMore}</T>
                </View>
              )}
              <T accessibilityRole="header" v="fine" tone="faint" style={{ fontFamily: F.semi, paddingHorizontal: 12, paddingTop: 14, paddingBottom: 6 }}>Group chats</T>
              <Pressable accessibilityRole="button" accessibilityLabel="New group" onPress={() => setMaking(true)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingVertical: 12, borderRadius: 16, backgroundColor: pressed ? c.mist : 'transparent' })}>
                <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center' }}>
                  <Plus size={20} color={c.paper} />
                </View>
                <T style={{ fontFamily: F.medium }}>New group</T>
              </Pressable>
              </>
            }
            contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 12, flexGrow: 1 }}
            ListEmptyComponent={chats.isLoading ? undefined : <Empty icon={<MessageSquare size={26} color={c.inkFaint} />} text="Search everything you and Impulse have said. Your group chats show here too." />}
            renderItem={({ item: g }) => (
              <Pressable accessibilityRole="button" onPress={() => openThread(g.id)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingVertical: 12, borderRadius: 16, backgroundColor: pressed ? c.mist : 'transparent' })}>
                <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.mist, alignItems: 'center', justifyContent: 'center' }}>
                  <Users size={20} color={c.inkSoft} />
                </View>
                <View style={{ flex: 1 }}>
                  <T style={{ fontFamily: F.medium }} numberOfLines={1}>{g.name}</T>
                  {g.last?.text ? <T v="small" tone="soft" numberOfLines={1}>{g.last.text}</T> : null}
                </View>
                {g.unread ? (
                  <View accessibilityLabel={`${g.unread} unread`} style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center' }}>
                    <T v="fine" tone="paper" style={{ fontFamily: F.semi }}>{g.unread > 99 ? '99+' : String(g.unread)}</T>
                  </View>
                ) : null}
              </Pressable>
            )}
          />
        )}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 12, paddingTop: 6 }}>
          <View style={{ flex: 1 }}>
            <Field value={q} onChangeText={setQ} placeholder="Search conversations" autoFocus returnKeyType="search" autoCorrect={false} accessibilityLabel="Search conversations" before={<SearchIcon size={18} color={c.inkFaint} />} />
          </View>
          <Round label="Close search" size={52} onPress={() => router.back()}>
            <X size={20} color={c.ink} />
          </Round>
        </View>
        {/* The home bar's room under the search field. With the keyboard up it is taken out of what the view rises by. */}
        <View style={{ height: insets.bottom }} />
      </KeyboardAvoidingView>
      <NewGroup
        open={making}
        onClose={() => setMaking(false)}
        onMade={(id) => {
          setMaking(false)
          void qc.invalidateQueries({ queryKey: ['chats'] })
          openThread(id)
        }}
      />
    </Screen>
  )
}

function Empty({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, gap: 14 }}>
      {icon}
      <T tone="soft" style={{ textAlign: 'center' }}>{text}</T>
    </View>
  )
}

// The pane that slides in from the left of the chat: the person's conversations (the threads Impulse has named), and a
// search over everything said with Impulse. The field sits at the bottom, by the thumb, with the way out beside it.
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useEffect, useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import { router } from 'expo-router'
import { useQuery } from '@tanstack/react-query'
import { MessageSquare, Search as SearchIcon, X } from 'lucide-react-native'
import { dayLabel, TOPIC_WORDS } from '@shared/chat'
import { openTopic } from '@/chat/Conversation'
import { api } from '@/lib/api'
import { Field, Round, Screen, T } from '@/ui/kit'
import { F, useTheme } from '@/theme'
import { RADIUS } from '@shared/tokens'

interface Topic { id: string; name: string; count: number; at: string }
interface Hit { id: string; at: string; from: string; text: string; thread: string; chat: string }

/** A search result opens the chat. */
const openThread = () => router.dismissTo('/')

export default function Search() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setAsked(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const hits = useQuery({ queryKey: ['chat-search', asked], queryFn: () => api<{ items: Hit[] }>(`/chat/search?q=${encodeURIComponent(asked)}`), enabled: asked.length >= 2 })
  const topics = useQuery({ queryKey: ['topics'], queryFn: () => api<{ topics: Topic[] }>('/topics') })
  const searching = asked.length >= 2

  return (
    <Screen edges={['top']}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-insets.bottom} style={{ flex: 1 }}>
        <T accessibilityRole="header" style={{ fontFamily: F.serif, fontSize: 30, lineHeight: 36, paddingHorizontal: 24, paddingTop: 16, paddingBottom: 12 }}>Impulse</T>
        {searching ? (
          <FlatList
            data={hits.data?.items ?? []}
            keyExtractor={(h) => h.id}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12, flexGrow: 1 }}
            ListEmptyComponent={hits.isFetching ? undefined : <Empty icon={<SearchIcon size={26} color={c.inkFaint} />} text={hits.isError ? 'Search could not be reached. Check your connection.' : 'Nothing found for that.'} />}
            renderItem={({ item: h }) => (
              <Pressable accessibilityRole="button" onPress={openThread} style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 12, borderRadius: RADIUS.card, backgroundColor: pressed ? c.mist : 'transparent', gap: 2 })}>
                <T v="fine" tone="faint">{`${h.chat}, ${dayLabel(h.at)}`}</T>
                <T numberOfLines={3}>{h.text}</T>
              </Pressable>
            )}
          />
        ) : (
          <FlatList
            data={topics.data?.topics ?? []}
            keyExtractor={(t) => t.id}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12, flexGrow: 1 }}
            // The conversations, as Instinct's app lists them: a speech bubble and the thread's name on each row, and
            // one quiet line under them saying how they come.
            renderItem={({ item: t }) => (
              <Pressable accessibilityRole="button" onPress={() => openTopic(t.id)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 12, borderRadius: RADIUS.card, backgroundColor: pressed ? c.mist : 'transparent' })}>
                <MessageSquare size={18} color={c.inkSoft} />
                <T style={{ flex: 1 }} numberOfLines={1}>{t.name}</T>
              </Pressable>
            )}
            ListFooterComponent={topics.isLoading ? undefined : <T v="small" tone="faint" style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 }}>{TOPIC_WORDS.noneMore}</T>}
          />
        )}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 12, paddingTop: 8 }}>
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
    </Screen>
  )
}

function Empty({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, gap: 16 }}>
      {icon}
      <T tone="soft" style={{ textAlign: 'center' }}>{text}</T>
    </View>
  )
}

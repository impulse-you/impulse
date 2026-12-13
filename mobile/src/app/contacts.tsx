// Every contact from their phone who is not on Impulse yet, to invite: by name, loaded a page at a time, with a
// search by name or number. "Invite" opens the phone's own messages with their link written, for them to send:
// Impulse never writes to someone's contacts itself.
import { useEffect, useState } from 'react'
import { ActivityIndicator, FlatList, Linking, Share, View } from 'react-native'
import { router } from 'expo-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ChevronLeft, Search } from 'lucide-react-native'
import { api } from '@/lib/api'
import { Field, Round, Screen, T } from '@/ui/kit'
import { F, useTheme } from '@/theme'
import { inviteText } from '@/lib/phonebook-rules'
import { Person, Small } from '@/ui/person'

interface Invitable { name: string; phone: string }

export default function Contacts() {
  const { c } = useTheme()
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setAsked(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const link = useQuery({ queryKey: ['connections'], queryFn: () => api<{ link: string }>('/connections') }).data?.link
  const list = useInfiniteQuery({
    queryKey: ['contacts-list', 'all', asked],
    queryFn: ({ pageParam }) => api<{ items: Invitable[]; more: boolean; next?: string }>(`/contacts/list?limit=50${asked ? `&q=${encodeURIComponent(asked)}` : ''}${pageParam ? `&after=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => (last.more ? last.next : undefined),
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const invite = (to: Invitable) => {
    if (!link) return
    const share = () => void Share.share({ message: inviteText(link) }).catch(() => undefined)
    void Linking.openURL(`sms:${to.phone}?body=${encodeURIComponent(inviteText(link))}`).catch(share)
  }
  return (
    <Screen edges={['top']}>
      <View style={{ height: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 }}>
        <Round label="Back" onPress={() => router.back()}>
          <ChevronLeft size={22} color={c.ink} />
        </Round>
        <T accessibilityRole="header" style={{ fontFamily: F.semi, fontSize: 17 }}>Invite your contacts</T>
        <Round label="Search your contacts" onPress={() => (setSearching((s) => !s), setQ(''))}>
          <Search size={20} color={c.ink} />
        </Round>
      </View>
      {searching ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
          <Field value={q} onChangeText={setQ} placeholder="Search by name or number" autoFocus autoCorrect={false} accessibilityLabel="Search by name or number" before={<Search size={18} color={c.inkFaint} />} />
        </View>
      ) : null}
      <FlatList
        data={items}
        keyExtractor={(p) => p.phone}
        keyboardShouldPersistTaps="handled"
        onEndReached={() => (list.hasNextPage && !list.isFetchingNextPage ? void list.fetchNextPage() : undefined)}
        onEndReachedThreshold={0.5}
        contentContainerStyle={{ paddingBottom: 40, flexGrow: 1 }}
        ListFooterComponent={list.isFetchingNextPage ? <ActivityIndicator color={c.inkFaint} style={{ marginVertical: 16 }} /> : undefined}
        ListEmptyComponent={
          list.isLoading ? <ActivityIndicator color={c.inkFaint} style={{ marginTop: 40 }} /> : <T tone="soft" style={{ textAlign: 'center', padding: 40 }}>{list.isError ? 'Your contacts could not be loaded. Check your connection.' : asked ? 'Nobody matches that.' : 'There is nobody left to invite.'}</T>
        }
        renderItem={({ item }) => (
          <Person name={item.name} phone={item.phone}>
            <Small label="Invite" onPress={() => invite(item)} />
          </Person>
        )}
      />
    </Screen>
  )
}

// The vault: the logins, cards and personal details Impulse may use for the person, by name only. What is inside
// each is never listed. This screen and the one that opens an item are kept out of screenshots and out of the
// phone's view of recent apps.
import { useState } from 'react'
import { ActivityIndicator, Modal, Pressable, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { useKeptPrivate } from '@/lib/private'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, CreditCard, HeartPulse, KeyRound, MapPin, Phone, Plus, UserRound } from 'lucide-react-native'
import { PERSONAL_KINDS, VAULT_SECTIONS, type Kind } from '@shared/vault-forms'
import { api } from '@/lib/api'
import { Round, Screen, T } from '@/ui/kit'
import { Card, Row, SheetTop } from '@/ui/rows'
import { F, ring, useTheme } from '@/theme'
import { RADIUS } from '@shared/tokens'

interface VaultItem { id: string; section: string; label: string; hint: string | null; sites: string[]; fields: string[] }

/** The line under an item's name: a hint Impulse may show, else its websites. One Impulse made says so. */
function detailOf(i: VaultItem): string | undefined {
  const hint = i.hint ?? (i.sites.join(', ') || undefined)
  return i.section === 'agent' ? ['Made by Impulse', hint].filter(Boolean).join(', ') : hint
}

export default function Vault() {
  useKeptPrivate()
  const { c, dark } = useTheme()
  const items = useQuery({ queryKey: ['vault'], queryFn: () => api<{ items: VaultItem[] }>('/vault'), gcTime: 0 })
  const [choosing, setChoosing] = useState(false)
  const add = (kind: Kind) => router.push({ pathname: '/vault-item', params: { kind } })
  const iconOf = (i: VaultItem) => {
    const Icon = i.section === 'card' ? CreditCard : i.section === 'insurance' ? HeartPulse : i.section !== 'personal' ? KeyRound : i.fields.includes('name') || i.fields.includes('date_of_birth') ? UserRound : i.fields.includes('address_line1') ? MapPin : i.fields.includes('phone') ? Phone : UserRound
    return <Icon size={20} color={c.ink} />
  }
  return (
    <Screen edges={['top']}>
      <SheetTop title="Vault" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 12 }}>
        <T v="small" tone="soft" style={{ paddingHorizontal: 8 }}>What Impulse may use for you. Passwords and card numbers are never shown again once saved, here or to Impulse’s models.</T>
        {items.isLoading ? <ActivityIndicator color={c.inkFaint} style={{ marginTop: 32 }} /> : null}
        {items.isError ? <T tone="soft" style={{ textAlign: 'center', padding: 24 }}>Your vault could not be loaded. Check your connection.</T> : null}
        {items.data
          ? VAULT_SECTIONS.map((s) => {
              const mine = items.data.items.filter((i) => (s.holds as readonly string[]).includes(i.section))
              return (
                <View key={s.id} style={{ gap: 12, marginTop: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 8 }}>
                    <T accessibilityRole="header" style={{ fontFamily: F.semi, fontSize: 17 }}>{s.title}</T>
                    <Round label={s.add} size={40} onPress={() => (s.id === 'personal' ? setChoosing(true) : add(s.id))}>
                      <Plus size={18} color={c.ink} />
                    </Round>
                  </View>
                  <Card>
                    {mine.length ? mine.map((i) => <Row key={i.id} icon={iconOf(i)} label={i.label} sub={detailOf(i)} onPress={() => router.push({ pathname: '/vault-item', params: { id: i.id } })} />) : <Row label={s.empty} />}
                  </Card>
                </View>
              )
            })
          : null}
      </ScrollView>
      <Modal visible={choosing} transparent animationType="fade" onRequestClose={() => setChoosing(false)} statusBarTranslucent navigationBarTranslucent>
        <Pressable accessibilityLabel="Close" onPress={() => setChoosing(false)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.28)', justifyContent: 'center', padding: 32 }}>
          <View style={[{ borderRadius: RADIUS.surface, backgroundColor: c.surface, overflow: 'hidden' }, ring(c, dark)]}>
            {PERSONAL_KINDS.map((k) => (
              <Pressable key={k.kind} accessibilityRole="button" onPress={() => (setChoosing(false), add(k.kind))} style={({ pressed }) => ({ minHeight: 56, justifyContent: 'center', paddingHorizontal: 20, opacity: pressed ? 0.6 : 1 })}>
                <T>{k.title}</T>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </Screen>
  )
}

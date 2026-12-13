// A card in the chat: a white card with a hairline ring, an icon tile, a title, a small line beneath, and one wide
// button. It is drawn from what is true now (chat/card-rules.ts), so pressing its button and coming back shows the
// new state without Impulse sending anything.
import { useEffect, useState } from 'react'
import { AppState, Linking, Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { useQuery } from '@tanstack/react-query'
import { Bell, Blocks, BookUser, FileText } from 'lucide-react-native'
import type { ChatCard } from '@shared/chat'
import { api } from '../lib/api'
import { notifyState, turnOn } from '../lib/notify'
import type { NotifyState } from '../lib/notify-state'
import { openLink } from '../lib/open'
import { F, ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { faceOf } from './card-rules'
import { RADIUS } from '@shared/tokens'

/** The cards drawn here: a choice and a task have their own (ChoiceCard, TaskCard). */
export function CardView({ card }: { card: Exclude<ChatCard, { kind: 'choice' | 'task' }> }) {
  const { c, dark } = useTheme()
  const contacts = useQuery({ queryKey: ['contacts'], queryFn: () => api<{ connected: boolean }>('/contacts'), enabled: card.kind === 'contacts' })
  const connectors = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Array<{ id: string; accounts: string[]; connected: boolean }> }>('/connectors'), enabled: card.kind === 'connect' })
  // Notifications are the phone's to say: asked when the card is drawn, and again when the app comes back from
  // the phone's own settings.
  const [notify, setNotify] = useState<NotifyState>()
  useEffect(() => {
    if (card.kind !== 'notifications') return
    const read = () => void notifyState().then(setNotify).catch(() => undefined)
    read()
    const sub = AppState.addEventListener('change', (now) => (now === 'active' ? read() : undefined))
    return () => sub.remove()
  }, [card.kind])
  const [busy, setBusy] = useState(false)

  const face = faceOf(card, {
    contacts: contacts.data?.connected,
    notifications: notify,
    connected: connectors.data ? Object.fromEntries(connectors.data.connectors.map((x) => [x.id, x.connected ? (x.accounts.length ? x.accounts : ['Your account']) : []])) : undefined,
  })
  const Icon = card.kind === 'contacts' ? BookUser : card.kind === 'notifications' ? Bell : card.kind === 'connect' ? Blocks : FileText
  const press = async () => {
    if (face.action === 'people') return router.push('/people')
    if (face.action === 'phone-settings') return void Linking.openSettings().catch(() => undefined)
    if (face.action === 'connect') return router.push('/connectors')
    if (face.action === 'open' && card.kind === 'file') return openLink(card.link)
    if (face.action === 'notify-on') {
      setBusy(true)
      try {
        setNotify(await turnOn())
      } finally {
        setBusy(false)
      }
    }
  }
  return (
    <View style={{ marginTop: 8, paddingHorizontal: 12, alignItems: 'flex-start' }}>
      <View style={[{ width: '78%', minWidth: 240, borderRadius: 22, backgroundColor: c.surface, padding: 12, gap: 12 }, ring(c, dark)]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={[{ width: 40, height: 40, borderRadius: RADIUS.card, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surface }, ring(c, dark)]}>
            <Icon size={20} color={c.ink} />
          </View>
          <View style={{ flex: 1 }}>
            <T style={{ fontFamily: F.semi }} numberOfLines={2}>{face.title}</T>
            <T v="fine" tone="faint" numberOfLines={1}>{face.line}</T>
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: !face.action || busy }} disabled={!face.action || busy} onPress={() => void press()} style={({ pressed }) => ({ height: 40, borderRadius: RADIUS.round, backgroundColor: c.mist, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}>
          <T v="small" style={{ fontFamily: F.semi, color: face.action ? c.ink : c.inkFaint }}>{face.button}</T>
        </Pressable>
      </View>
    </View>
  )
}

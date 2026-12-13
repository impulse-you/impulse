// Settings, behind Impulse's picture: the lines Impulse answers on, the account's pages, notifications and the
// look, the files Impulse has made, help, and signing out. One screen that slides up over the chat.
import { Mark } from '@/ui/Mark'
import { useEffect, useState } from 'react'
import { AppState, Linking, Modal, Pressable, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Bell, Blocks, Check, ChevronDown, CircleHelp, FileText, KeyRound, ListChecks, LogOut, Mail, MessageCircle, MessageSquare, Palette, Phone, Send, ShieldCheck, Smartphone, UserRound } from 'lucide-react-native'
import { taskGroup, type TaskRow } from '@shared/task'
import { formatPhone } from '@shared/phone'
import { api } from '@/lib/api'
import { fileDate, linesOf } from '@/lib/lines'
import { notifyState, turnOff, turnOn } from '@/lib/notify'
import type { NotifyState } from '@/lib/notify-state'
import { openLink } from '@/lib/open'
import { useSession } from '@/lib/session'
import { Button, Screen, T } from '@/ui/kit'
import { Card, Heading, Row, SheetTop, Toggle } from '@/ui/rows'
import { F, ring, useTheme, type ThemeChoice } from '@/theme'
import { RADIUS, TYPE } from '@shared/tokens'

interface FileItem { id: string; title: string; at: string; kind: string; public: boolean; link: string }
const LOOKS: Array<{ value: ThemeChoice; label: string }> = [{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]

export default function Settings() {
  const [wrote, setWrote] = useState(0)
  const { c, dark, choice, setChoice } = useTheme()
  const session = useSession()
  const me = session.me
  const [looks, setLooks] = useState(false)
  const [leaving, setLeaving] = useState(false)

  // Notifications: read when the screen opens and again when the app comes back from the phone's own settings.
  const [notify, setNotify] = useState<NotifyState>()
  const [turning, setTurning] = useState(false)
  useEffect(() => {
    const read = () => void notifyState().then(setNotify).catch(() => undefined)
    read()
    const sub = AppState.addEventListener('change', (now) => (now === 'active' ? read() : undefined))
    return () => sub.remove()
  }, [])
  const flip = async (on: boolean) => {
    setTurning(true)
    try {
      setNotify(await (on ? turnOn() : turnOff()))
    } finally {
      setTurning(false)
    }
  }

  const connectors = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Array<{ connected: boolean }> }>('/connectors') })
  const connected = connectors.data?.connectors.filter((x) => x.connected).length
  const files = useInfiniteQuery({
    queryKey: ['pages'],
    queryFn: ({ pageParam }) => api<{ items: FileItem[]; more: boolean }>(`/pages${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => (last.more ? last.items.at(-1)?.at : undefined),
  })
  const allFiles = files.data?.pages.flatMap((p) => p.items) ?? []
  const tasks = useQuery({ queryKey: ['tasks'], queryFn: () => api<{ items: TaskRow[] }>('/tasks') })
  const underWay = tasks.data?.items.filter((t) => taskGroup(t.status) === 'important').length

  const icons: Record<string, React.ReactNode> = {
    whatsapp: <MessageCircle size={20} color={c.ink} />,
    imessage: <MessageSquare size={20} color={c.ink} />,
    telegram: <Send size={20} color={c.ink} />,
    call: <Phone size={20} color={c.ink} />,
    email: <Mail size={20} color={c.ink} />,
  }
  const lines = me ? linesOf(me.numbers, me.user.agentEmail) : []

  return (
    <Screen edges={['top']}>
      <View style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 }} pointerEvents="box-none">
        <Screen edges={['top']} pointerEvents="box-none" style={{ flex: 0, backgroundColor: 'transparent' }}>
          <SheetTop onClose={() => router.back()} />
        </Screen>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <View style={{ alignItems: 'center', gap: 12, paddingTop: 16, paddingBottom: 8 }}>
          {/* A tap on the mark writes "im" once, as the pen does while Impulse replies (the owner, 2026-12-12). */}
          <Pressable accessibilityRole="button" accessibilityLabel="Impulse" onPress={() => setWrote((n) => n + 1)} style={[{ width: 84, height: 84, borderRadius: RADIUS.round, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }, ring(c, dark)]}>
            {/* The drawing takes no touch of its own, so a tap anywhere in the circle, the empty part too, reaches the button. */}
            <View pointerEvents="none">
              <Mark size={84} wrote={wrote} />
            </View>
          </Pressable>
          <T accessibilityRole="header" style={{ fontFamily: F.semi, fontSize: TYPE.heading.size, lineHeight: 30 }}>Impulse</T>
        </View>

        {lines.length ? (
          <Card>
            {lines.map((l) => (
              <Row key={l.key} icon={icons[l.key]} label={l.label} value={l.key === 'email' || l.key === 'telegram' ? l.value : formatPhone(l.value)} onPress={() => void Linking.openURL(l.url).catch(() => undefined)} />
            ))}
          </Card>
        ) : null}

        <Card>
          <Row icon={<ListChecks size={20} color={c.ink} />} label="Tasks" value={underWay ? `${underWay} under way` : undefined} onPress={() => router.push('/tasks')} />
        </Card>

        <Card>
          <Row icon={<UserRound size={20} color={c.ink} />} label="Your account" onPress={() => router.push('/account')} />
          <Row icon={<ShieldCheck size={20} color={c.ink} />} label="Privacy" onPress={() => router.push('/privacy')} />
          <Row icon={<Blocks size={20} color={c.ink} />} label="Connectors" value={connected ? String(connected) : undefined} onPress={() => router.push('/connectors')} />
          <Row icon={<KeyRound size={20} color={c.ink} />} label="Vault" onPress={() => router.push('/vault')} />
        </Card>

        <Card>
          <Row
            icon={<Bell size={20} color={c.ink} />}
            label="Notifications"
            sub={notify === 'unavailable' ? 'Not available on this phone' : notify === 'blocked' ? 'Turned off in your phone’s settings' : undefined}
            onPress={notify === 'blocked' ? () => void Linking.openSettings().catch(() => undefined) : undefined}
            right={<Toggle label="Notifications" on={notify === 'on'} disabled={turning || notify === undefined || notify === 'unavailable'} onChange={(on) => void flip(on)} />}
          />
          <Row icon={<Smartphone size={20} color={c.ink} />} label="Appearance" onPress={() => setLooks(true)} right={<View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><T tone="soft">{LOOKS.find((l) => l.value === choice)?.label}</T><ChevronDown size={16} color={c.inkFaint} /></View>} />
          {/* The design system's catalog, only while Impulse is being built (Expo Go or a dev client). */}
          {__DEV__ ? <Row icon={<Palette size={20} color={c.ink} />} label="Design" onPress={() => router.push('/design')} /> : null}
        </Card>

        {allFiles.length ? (
          <>
            <Heading>Files</Heading>
            <Card>
              {allFiles.map((f) => (
                <Row key={f.id} icon={<FileText size={20} color={c.ink} />} label={f.title} sub={fileDate(f.at)} onPress={() => openLink(f.link)} />
              ))}
            </Card>
            {files.hasNextPage ? <Button label="Show more files" kind="quiet" size="md" busy={files.isFetchingNextPage} onPress={() => void files.fetchNextPage()} /> : null}
          </>
        ) : null}

        <Card>
          <Row icon={<CircleHelp size={20} color={c.ink} />} label="Help" onPress={() => router.push('/help')} />
        </Card>

        <Card>
          <Row icon={<LogOut size={20} color={c.bad} />} label={leaving ? 'Signing out' : 'Sign out'} danger disabled={leaving} onPress={() => (setLeaving(true), void session.signOut())} />
        </Card>
      </ScrollView>

      <Modal visible={looks} transparent animationType="fade" onRequestClose={() => setLooks(false)} statusBarTranslucent navigationBarTranslucent>
        <Pressable accessibilityLabel="Close" onPress={() => setLooks(false)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.28)', justifyContent: 'center', padding: 32 }}>
          <View accessibilityRole="radiogroup" style={[{ borderRadius: RADIUS.surface, backgroundColor: c.surface, overflow: 'hidden' }, ring(c, dark)]}>
            {LOOKS.map((l) => (
              <Pressable key={l.value} accessibilityRole="radio" accessibilityState={{ selected: choice === l.value }} onPress={() => (setChoice(l.value), setLooks(false))} style={({ pressed }) => ({ minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, opacity: pressed ? 0.6 : 1 })}>
                <T>{l.label}</T>
                {choice === l.value ? <Check size={18} color={c.ink} /> : null}
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </Screen>
  )
}

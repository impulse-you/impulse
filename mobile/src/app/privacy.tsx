// Privacy: the choices about their data. Whether what goes wrong in their tasks helps improve Impulse, whether
// trusted people's Impulses can reach theirs, the contacts connected from this phone, a copy of everything
// Impulse keeps, and deleting what came from connected accounts.
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { router } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookUser, ChevronLeft, Download, FileUp, Trash2 } from 'lucide-react-native'
import { api, reason } from '@/lib/api'
import { disconnectContacts } from '@/lib/contacts'
import { useSession } from '@/lib/session'
import { Confirm } from '@/ui/Confirm'
import { ErrorLine, Screen, T } from '@/ui/kit'
import { Card, Heading, Row, SheetTop, Toggle } from '@/ui/rows'
import { useTheme } from '@/theme'

export default function Privacy() {
  const { c } = useTheme()
  const session = useSession()
  const qc = useQueryClient()
  const u = session.me?.user
  const book = useQuery({ queryKey: ['contacts'], queryFn: () => api<{ connected: boolean; total: number }>('/contacts') })
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [asking, setAsking] = useState<'contacts' | 'imported'>()
  if (!u) return null
  const change = async (set: Record<string, boolean>) => {
    setSaving(true)
    setError(undefined)
    try {
      await api('/me', set)
      await session.refresh()
    } catch (e) {
      setError(reason(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Screen edges={['top']}>
      <SheetTop title="Privacy" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 14 }}>
        <ErrorLine>{error}</ErrorLine>
        <Card>
          <Row
            label="Improve Impulse for everyone"
            sub={u.trainingOptIn ? 'What went wrong in your tasks, with anything personal removed, helps Impulse get better.' : 'Your data is not used to improve Impulse.'}
            right={<Toggle label="Improve Impulse for everyone" on={u.trainingOptIn} disabled={saving} onChange={(v) => void change({ trainingOptIn: v })} />}
          />
          <Row
            label="Trusted people can reach your Impulse"
            sub={u.connectionsOn ? 'Your Impulse can talk to the Impulse of each person you trust.' : 'Nobody’s Impulse can reach yours, and yours reaches none.'}
            right={<Toggle label="Trusted people can reach your Impulse" on={u.connectionsOn} disabled={saving} onChange={(v) => void change({ connectionsOn: v })} />}
          />
        </Card>

        <Heading>Contacts from this phone</Heading>
        <Card>
          {book.data?.connected ? (
            <Row icon={<BookUser size={20} color={c.ink} />} label="Disconnect and delete" sub={`Impulse keeps ${book.data.total} of your contacts, by name and number.`} danger onPress={() => setAsking('contacts')} />
          ) : (
            <Row icon={<BookUser size={20} color={c.ink} />} label="Not connected" sub="Impulse keeps none of your contacts. You can connect them in Trusted Network." onPress={() => router.push('/people')} />
          )}
        </Card>

        <Heading>Your data</Heading>
        <Card>
          <Row icon={<Download size={20} color={c.ink} />} label="Download my data" sub="Everything Impulse keeps for you, in one file." onPress={() => router.push('/export')} />
          <Row icon={<FileUp size={20} color={c.ink} />} label="Import from Instinct" onPress={() => router.push({ pathname: '/web', params: { to: '/settings/privacy' } })} />
          <Row icon={<Trash2 size={20} color={c.bad} />} label="Delete imported data" sub="What Impulse learned from your connected accounts." danger onPress={() => setAsking('imported')} />
        </Card>
        <T v="fine" tone="faint" style={{ paddingHorizontal: 6 }}>To delete your account and everything with it, go to Your account.</T>
      </ScrollView>
      <Confirm
        open={asking === 'contacts'}
        title="Disconnect your contacts?"
        text="Impulse deletes every contact it keeps from this phone. People you already trust stay in your network."
        action="Disconnect and delete"
        danger
        onClose={() => setAsking(undefined)}
        onConfirm={async () => {
          await disconnectContacts()
          await Promise.all([qc.invalidateQueries({ queryKey: ['contacts'] }), qc.invalidateQueries({ queryKey: ['contacts-list'] })])
        }}
      />
      <Confirm
        open={asking === 'imported'}
        title="Delete imported data?"
        text="Impulse deletes what it read and learned from your connected accounts, such as its copies of your mail and calendar. The accounts stay connected. This cannot be undone."
        action="Delete"
        danger
        onClose={() => setAsking(undefined)}
        onConfirm={async () => void (await api('/me/delete-imported', {}))}
      />
    </Screen>
  )
}

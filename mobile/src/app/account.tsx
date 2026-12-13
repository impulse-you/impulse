// Your account: the name Impulse calls them by, the number and email it knows them by, and deleting the account.
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { ChevronLeft } from 'lucide-react-native'
import { formatPhone } from '@shared/phone'
import { api, reason } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Confirm } from '@/ui/Confirm'
import { Button, ErrorLine, Field, Screen, T } from '@/ui/kit'
import { Card, Heading, Row, SheetTop } from '@/ui/rows'
import { F, useTheme } from '@/theme'

export default function Account() {
  const { c } = useTheme()
  const session = useSession()
  const u = session.me?.user
  const [name, setName] = useState(u?.name ?? '')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string>()
  const [deleting, setDeleting] = useState(false)
  if (!u) return null
  const changed = name.trim() !== (u.name ?? '') && name.trim().length > 0
  const save = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await api('/me', { name: name.trim() })
      await session.refresh()
      setSaved(true)
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Screen edges={['top']}>
      <SheetTop title="Your account" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <View style={{ gap: 8, paddingHorizontal: 4 }}>
          <T v="small" style={{ fontFamily: F.medium }}>Name</T>
          <Field value={name} onChangeText={(v) => (setName(v), setSaved(false))} autoCapitalize="words" autoComplete="name" accessibilityLabel="Name" />
          <ErrorLine>{error}</ErrorLine>
          {changed ? <Button label="Save" size="md" busy={busy} onPress={() => void save()} /> : saved ? <T v="small" tone="soft" accessibilityLiveRegion="polite">Saved</T> : null}
        </View>
        <Card>
          <Row label="Phone" value={formatPhone(u.phone)} />
          <Row label="Email" value={u.email ?? 'Not set'} />
          <Row label="Time zone" value={u.timeZone} />
          {u.agentEmail ? <Row label="Impulse’s address for you" sub={u.agentEmail} /> : null}
        </Card>
        <Heading>Delete account</Heading>
        <Card>
          <Row label="Delete account" sub="Delete your account and everything kept with it." danger onPress={() => setDeleting(true)} />
        </Card>
      </ScrollView>
      <Confirm
        open={deleting}
        title="Delete your account?"
        text="Your conversations, memory, vault, connections, pages and files are erased. This cannot be undone."
        action="Delete account"
        typed="DELETE"
        danger
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          await api('/me/delete', { confirm: 'DELETE' })
          // The account is gone: this phone forgets it too.
          await session.signOut()
        }}
      />
    </Screen>
  )
}

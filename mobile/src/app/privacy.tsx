// Privacy: whether trusted people's Impulses can reach this one, a copy of everything Impulse keeps, bringing over
// an Instinct export, and deleting what came from connected accounts. Everything stays on this phone, so there is no
// sharing to choose about beyond these.
import { REACH } from '@shared/trusted'
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { router } from 'expo-router'
import * as DocumentPicker from 'expo-document-picker'
import { ChevronLeft, Download, FileUp, Trash2 } from 'lucide-react-native'
import { api, reason } from '@/lib/api'
import { upload } from '@/lib/upload'
import { useSession } from '@/lib/session'
import { Confirm } from '@/ui/Confirm'
import { ErrorLine, Screen } from '@/ui/kit'
import { Card, Heading, Row, SheetTop, Toggle } from '@/ui/rows'
import { useTheme } from '@/theme'

export default function Privacy() {
  const { c } = useTheme()
  const session = useSession()
  const u = session.me?.user
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [asking, setAsking] = useState(false)
  if (!u) return null
  // An Instinct export goes into the chat as if sent there: Impulse reads it in the background (local/import.ts).
  const fromInstinct = async () => {
    setError(undefined)
    try {
      const r = await DocumentPicker.getDocumentAsync({ type: ['application/zip', 'application/x-zip-compressed'], copyToCacheDirectory: true })
      const f = r.canceled ? undefined : r.assets[0]
      if (!f) return
      const up = await upload(f.uri, 'application/zip', f.name)
      await api('/chat/send', { id: `instinct-${Date.now()}`, text: '', files: [{ key: up.key, name: f.name, mime: 'application/zip', size: f.size }] })
      router.dismissTo('/')
    } catch (e) {
      setError(reason(e))
    }
  }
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
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <Card>
          <Row label={REACH.label} sub={u.connectionsOn ? REACH.on : REACH.off} right={<Toggle label={REACH.label} on={u.connectionsOn} disabled={saving} onChange={(v) => void change({ connectionsOn: v })} />} />
        </Card>
        <ErrorLine>{error}</ErrorLine>
        <Heading>Your data</Heading>
        <Card>
          <Row icon={<Download size={20} color={c.ink} />} label="A copy of Impulse" sub="Save everything in one file, or restore one." onPress={() => router.push('/export')} />
          <Row icon={<FileUp size={20} color={c.ink} />} label="Bring over from Instinct" sub="Choose the zip from Instinct’s Download my data." onPress={() => void fromInstinct()} />
          <Row icon={<Trash2 size={20} color={c.bad} />} label="Delete imported data" sub="What Impulse learned from your connected accounts." danger onPress={() => setAsking(true)} />
        </Card>
      </ScrollView>
      <Confirm
        open={asking}
        title="Delete imported data?"
        text="What Impulse learned from your connected accounts and from imports is deleted from this phone. Your conversation stays."
        action="Delete"
        danger
        onClose={() => setAsking(false)}
        onConfirm={async () => void (await api('/me/delete-imported', {}))}
      />
    </Screen>
  )
}

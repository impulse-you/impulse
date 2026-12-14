// A copy of Impulse: everything it keeps on this phone in one file, saved wherever the person likes, and restoring
// one on a new phone (local/export.ts). With no account, this is how a person moves phones.
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import * as DocumentPicker from 'expo-document-picker'
import { ChevronLeft, Download, Upload } from 'lucide-react-native'
import { useQueryClient } from '@tanstack/react-query'
import { api, reason } from '@/lib/api'
import { emitLive } from '@/lib/live'
import { useSession } from '@/lib/session'
import { Confirm } from '@/ui/Confirm'
import { ErrorLine, Screen, T } from '@/ui/kit'
import { Card, Row, SheetTop } from '@/ui/rows'
import { useTheme } from '@/theme'

export default function Copy() {
  const { c } = useTheme()
  const qc = useQueryClient()
  const session = useSession()
  const [busy, setBusy] = useState<string>()
  const [said, setSaid] = useState<string>()
  const [error, setError] = useState<string>()
  const [restoring, setRestoring] = useState<string>()
  const save = async () => {
    setBusy('save')
    setError(undefined)
    try {
      await api('/me/copy', {})
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(undefined)
    }
  }
  const choose = async () => {
    const r = await DocumentPicker.getDocumentAsync({ type: 'application/json', copyToCacheDirectory: true })
    if (!r.canceled && r.assets[0]) setRestoring(r.assets[0].uri)
  }
  return (
    <Screen edges={['top']}>
      <SheetTop title="A copy of Impulse" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <View style={{ paddingHorizontal: 4 }}>
          <T tone="soft">Everything Impulse keeps on this phone, in one file you save where you like. Open it on a new phone to carry on there. It never holds your passwords, account sign-ins or keys.</T>
        </View>
        <Card>
          <Row icon={<Download size={20} color={c.ink} />} label={busy === 'save' ? 'Saving a copy' : 'Save a copy'} disabled={!!busy} onPress={() => void save()} />
          <Row icon={<Upload size={20} color={c.ink} />} label="Restore from a copy" sub="Takes the place of what is on this phone." disabled={!!busy} onPress={() => void choose()} />
        </Card>
        <ErrorLine>{error}</ErrorLine>
        {said ? <T v="small" tone="soft" accessibilityLiveRegion="polite" style={{ textAlign: 'center' }}>{said}</T> : null}
      </ScrollView>
      <Confirm
        open={!!restoring}
        title="Restore this copy?"
        text="What Impulse keeps on this phone now is replaced by the copy."
        action="Restore"
        onClose={() => setRestoring(undefined)}
        onConfirm={async () => {
          await api('/me/restore', { uri: restoring })
          await qc.invalidateQueries()
          await session.refresh()
          emitLive({ t: 'thread', id: 'impulse' })
          setSaid('Restored.')
        }}
      />
    </Screen>
  )
}

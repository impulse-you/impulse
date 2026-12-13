// Connectors: the accounts Impulse can work with (Google and the rest), which are connected, and connecting or
// disconnecting one. The same list as Settings on the web, from the same call.
import { ready, SOON_HEADING, soonLabel } from '@shared/connectors'
import { useEffect, useState } from 'react'
import { ActivityIndicator, AppState, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft } from 'lucide-react-native'
import { api, reason } from '@/lib/api'
import { connectAccount } from '@/lib/connect'
import { Confirm } from '@/ui/Confirm'
import { Button, ErrorLine, Screen, T } from '@/ui/kit'
import { Card, Heading, Row, SheetTop } from '@/ui/rows'
import { F, useTheme } from '@/theme'

interface Connector { id: string; name: string; description?: string; connected: boolean; accounts: string[]; broken: string[]; /** Set up on the server, so it can be connected today. */ available?: boolean; beta?: boolean }

export default function Connectors() {
  const { c } = useTheme()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Connector[] }>('/connectors') })
  const [error, setError] = useState<string>()
  const [opening, setOpening] = useState<string>()
  const [removing, setRemoving] = useState<{ id: string; name: string; account?: string }>()
  // Connecting happens in the browser: what is connected is asked again each time the app comes back to the front.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (now) => (now === 'active' ? void qc.invalidateQueries({ queryKey: ['connectors'] }) : undefined))
    return () => sub.remove()
  }, [qc])

  const connect = async (id: string) => {
    setOpening(id)
    setError(undefined)
    try {
      await connectAccount(id)
    } catch (e) {
      setError(reason(e))
    } finally {
      setOpening(undefined)
    }
  }
  // One the server has not set up is not offered: it is listed as coming soon, as on the web.
  const soon = (list.data?.connectors ?? []).filter((x) => !ready(x))
  return (
    <Screen edges={['top']}>
      <SheetTop title="Connectors" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <T v="small" tone="soft" style={{ paddingHorizontal: 8 }}>Connect an account and Impulse can read it and act in it for you. Connecting opens your browser to sign in.</T>
        <ErrorLine>{error}</ErrorLine>
        {list.isLoading ? <ActivityIndicator color={c.inkFaint} style={{ marginTop: 32 }} /> : null}
        {list.isError ? <T tone="soft" style={{ textAlign: 'center', padding: 24 }}>Your accounts could not be loaded. Check your connection.</T> : null}
        {(list.data?.connectors ?? []).filter(ready).map((x) => (
          <Card key={x.id}>
            <View style={{ padding: 16, gap: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View style={{ flex: 1 }}>
                  <T style={{ fontFamily: F.semi }}>{x.name}</T>
                  <T v="small" tone="soft">{x.connected ? (x.accounts.length ? x.accounts.join(', ') : 'Connected') : 'Not connected'}</T>
                </View>
                <Button label={x.connected ? 'Add another' : 'Connect'} size="sm" kind={x.connected ? 'outline' : 'ink'} busy={opening === x.id} onPress={() => void connect(x.id)} />
              </View>
              {x.broken.length ? <T v="small" tone="bad">{`${x.broken.filter(Boolean).join(', ') || 'This account'} stopped letting Impulse in. Connect it again.`}</T> : null}
              {x.connected ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {(x.accounts.length ? x.accounts : [undefined]).map((account) => (
                    <Button key={account ?? 'all'} label={account ? `Disconnect ${account}` : 'Disconnect'} size="sm" kind="quiet" onPress={() => setRemoving({ id: x.id, name: x.name, ...(account ? { account } : {}) })} />
                  ))}
                </View>
              ) : null}
            </View>
          </Card>
        ))}
        {soon.length ? (
          <>
            <Heading>{SOON_HEADING}</Heading>
            <Card>
              {soon.map((x) => (
                <Row key={x.id} label={x.name} sub={x.description} right={<T v="fine" tone="faint">{soonLabel(x)}</T>} />
              ))}
            </Card>
          </>
        ) : null}
      </ScrollView>
      <Confirm
        open={!!removing}
        title={`Disconnect ${removing?.name ?? ''}?`}
        text={`Impulse will stop reading and using ${removing?.account ?? 'this account'}. What it already learned stays until you delete imported data, under Privacy.`}
        action="Disconnect"
        danger
        onClose={() => setRemoving(undefined)}
        onConfirm={async () => {
          if (!removing) return
          await api(`/connectors/${removing.id}/disconnect`, removing.account ? { account: removing.account } : {})
          await qc.invalidateQueries({ queryKey: ['connectors'] })
        }}
      />
    </Screen>
  )
}

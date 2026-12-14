// Trusted people, behind the people button: the Impulses this one works with, phone to phone. Connecting is a code
// the person sends from the share sheet and a code that comes back; requests wait here for Accept or Decline; each
// trusted person shows what they may learn, set in plain words in the chat. Nobody is shown as being on Impulse:
// there is no list of who is, only the people the person chose to connect with.
import { useState } from 'react'
import { ActivityIndicator, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link2, Phone, Users } from 'lucide-react-native'
import { TYPE } from '@shared/tokens'
import { api, reason } from '@/lib/api'
import { Button, ErrorLine, Field, Round, Screen, T } from '@/ui/kit'
import { Person, Small } from '@/ui/person'
import { Card, Heading, Row, SheetTop } from '@/ui/rows'
import { F, useTheme } from '@/theme'

interface Trusted { userId: string; name: string; phone: string; status: 'active' | 'pending_mine' | 'pending_theirs' | 'blocked'; connectionId: string; access: string }

export default function People() {
  const { c } = useTheme()
  const qc = useQueryClient()
  const network = useQuery({ queryKey: ['connections'], queryFn: () => api<{ code: string; contacts: Trusted[] }>('/connections') })
  const [pasted, setPasted] = useState('')
  const [error, setError] = useState<string>()
  const [working, setWorking] = useState<string>()

  async function act(key: string, path: string, body: Record<string, unknown> = {}) {
    setWorking(key)
    setError(undefined)
    try {
      await api(path, body)
      await qc.invalidateQueries({ queryKey: ['connections'] })
      if (key === 'paste') setPasted('')
    } catch (e) {
      setError(reason(e))
    } finally {
      setWorking(undefined)
    }
  }

  const all = network.data?.contacts ?? []
  const trusted = all.filter((p) => p.status === 'active')
  const asking = all.filter((p) => p.status === 'pending_mine')
  const waiting = all.filter((p) => p.status === 'pending_theirs')

  return (
    <Screen edges={['top']}>
      <SheetTop
        title="Trusted people"
        onClose={() => router.back()}
        right={
          <Round label="Share your code" onPress={() => void act('share', '/connections/share')}>
            <Link2 size={20} color={c.ink} />
          </Round>
        }
      />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        {network.isLoading ? <ActivityIndicator color={c.inkFaint} style={{ marginTop: 40 }} /> : null}
        {!network.isLoading && !trusted.length ? (
          <View style={{ alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingTop: 20, paddingBottom: 4 }}>
            <Users size={32} color={c.inkSoft} />
            <T style={{ fontFamily: F.medium, fontSize: TYPE.body.size, textAlign: 'center' }}>Connect with the people you plan with</T>
            <T v="small" tone="soft" style={{ textAlign: 'center' }}>Your Impulse and theirs can find times that suit you both and pass on messages. You send your code from your own messaging app, and they send theirs back.</T>
          </View>
        ) : null}

        <Card>
          <Row icon={<Phone size={20} color={c.ink} />} label="Call Impulse" sub="Talk to your own Impulse, out loud." onPress={() => router.push('/call')} />
        </Card>

        <Card>
          <View style={{ padding: 16, gap: 12 }}>
            <Button label="Share your code" size="md" busy={working === 'share'} onPress={() => void act('share', '/connections/share')} />
            <Field value={pasted} onChangeText={setPasted} placeholder="Paste a code you were sent" autoCapitalize="none" autoCorrect={false} accessibilityLabel="Paste a code you were sent" />
            {pasted.trim() ? <Button label="Add" kind="outline" size="md" busy={working === 'paste'} onPress={() => void act('paste', '/connections/paste', { text: pasted })} /> : null}
          </View>
        </Card>
        <ErrorLine>{error}</ErrorLine>

        {asking.length ? (
          <>
            <Heading>Asking to connect</Heading>
            <Card>
              {asking.map((p) => (
                <Person key={p.connectionId} name={p.name} phone={p.phone}>
                  <Small label="Decline" busy={working === `d${p.connectionId}`} onPress={() => void act(`d${p.connectionId}`, `/connections/${p.connectionId}/decline`)} />
                  <Small label="Accept" strong busy={working === `a${p.connectionId}`} onPress={() => void act(`a${p.connectionId}`, `/connections/${p.connectionId}/accept`)} />
                </Person>
              ))}
            </Card>
          </>
        ) : null}

        {trusted.length ? (
          <>
            <Heading>Your trusted people</Heading>
            <Card>
              {trusted.map((p) => (
                <View key={p.connectionId}>
                  <Person name={p.name} phone={p.phone}>
                    <Small label="Remove" busy={working === `r${p.connectionId}`} onPress={() => void act(`r${p.connectionId}`, `/connections/${p.connectionId}/remove`)} />
                  </Person>
                  <T v="fine" tone="faint" style={{ paddingHorizontal: 20, paddingBottom: 12 }}>{`Can learn ${p.access}. Tell Impulse in the chat to change it.`}</T>
                </View>
              ))}
            </Card>
          </>
        ) : null}

        {waiting.length ? (
          <>
            <Heading>Waiting for their code</Heading>
            <Card>
              {waiting.map((p) => (
                <Person key={p.connectionId} name={p.name} phone={p.phone}>
                  <Small label="Remove" busy={working === `r${p.connectionId}`} onPress={() => void act(`r${p.connectionId}`, `/connections/${p.connectionId}/remove`)} />
                </Person>
              ))}
            </Card>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  )
}

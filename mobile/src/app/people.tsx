// Trusted Network, behind the people button: the people whose Impulse works with theirs, requests waiting for an
// answer, the contacts from their phone who are on Impulse (to add), and the rest (to invite). The link button
// shares their own link, which connects whoever opens it.
//
// Connecting the phone's contacts is explained here first, in full, and the phone's own question is asked only by
// the tap on "Connect contacts" that follows the explanation. Saying no leaves everything else on this screen
// working: people can still be added by the link.
import { CALL_THEIR } from '@shared/trusted'
import { useEffect, useState } from 'react'
import { ActivityIndicator, Linking, Pressable, ScrollView, Share, View } from 'react-native'
import { router } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Ellipsis, Link2, Phone, Users } from 'lucide-react-native'
import { api, reason } from '@/lib/api'
import { askForContacts, syncContacts, syncIfDue } from '@/lib/contacts'
import { CONTACTS_DISCLOSURE, inviteText } from '@/lib/phonebook-rules'
import { useSession } from '@/lib/session'
import { Button, ErrorLine, Round, Screen, T } from '@/ui/kit'
import { Person, Small } from '@/ui/person'
import { Card, Heading, Row, SheetTop } from '@/ui/rows'
import { CallBar } from '@/call/CallBar'
import { canCall } from '@/call/engine'
import { startCall, type Callee } from '@/call/session'
import { F, useTheme } from '@/theme'
import { TYPE } from '@shared/tokens'

interface Trusted { userId: string; name: string; phone: string; status: 'active' | 'pending_mine' | 'pending_theirs' | 'blocked'; connectionId: string }
interface Known { name: string; phone: string; state: 'add' | 'asked' | 'trusted' }
interface Invitable { name: string; phone: string }

export default function People() {
  const { c } = useTheme()
  const qc = useQueryClient()
  const me = useSession().me
  const network = useQuery({ queryKey: ['connections'], queryFn: () => api<{ link: string; contacts: Trusted[] }>('/connections') })
  const book = useQuery({ queryKey: ['contacts'], queryFn: () => api<{ connected: boolean; total: number; people: Known[] }>('/contacts') })
  const some = useQuery({ queryKey: ['contacts-list', 'first'], queryFn: () => api<{ items: Invitable[] }>('/contacts/list?limit=5'), enabled: !!book.data?.connected })
  const [finding, setFinding] = useState(false)
  const [error, setError] = useState<string>()
  const [working, setWorking] = useState<string>()

  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['connections'] }), qc.invalidateQueries({ queryKey: ['contacts'] }), qc.invalidateQueries({ queryKey: ['contacts-list'] })])

  // Someone who connected before and still allows it has the list brought up to date here, once a week at most:
  // the server lets one account start only a few syncs a day.
  useEffect(() => {
    if (!book.data?.connected) return
    void syncIfDue(me?.user.country ?? 'US').then(refresh).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.data?.connected])

  async function find() {
    setFinding(true)
    setError(undefined)
    try {
      await syncContacts(me?.user.country ?? 'US')
      await refresh()
    } catch (e) {
      setError(reason(e))
    } finally {
      setFinding(false)
    }
  }

  async function connect() {
    setError(undefined)
    const access = await askForContacts().catch(() => 'ask' as const)
    if (access === 'granted') return find()
    // Told no for good: only the phone's own settings can change that.
    if (access === 'blocked') return void Linking.openSettings().catch(() => undefined)
  }

  async function act(key: string, path: string, body: Record<string, unknown> = {}) {
    setWorking(key)
    setError(undefined)
    try {
      await api(path, body)
      await refresh()
    } catch (e) {
      setError(reason(e))
    } finally {
      setWorking(undefined)
    }
  }

  const link = network.data?.link
  const share = () => link && void Share.share({ message: inviteText(link) }).catch(() => undefined)
  const invite = (to: Invitable) => link && void Linking.openURL(`sms:${to.phone}?body=${encodeURIComponent(inviteText(link))}`).catch(share)

  const all = network.data?.contacts ?? []
  const trusted = all.filter((p) => p.status === 'active')
  const asking = all.filter((p) => p.status === 'pending_mine')
  const blocked = all.filter((p) => p.status === 'blocked')
  const known = (book.data?.people ?? []).filter((p) => p.state !== 'trusted')
  const loading = network.isLoading || book.isLoading
  // A call inside the app needs the app's own build (it is not in Expo Go), so the buttons show only there.
  const calls = canCall()
  const call = (to?: Callee) => {
    startCall(to)
    router.push('/call')
  }

  return (
    <Screen edges={['top']}>
      <SheetTop
        title="Trusted Network"
        onClose={() => router.back()}
        right={
          <Round label="Share your link" onPress={share}>
            <Link2 size={20} color={c.ink} />
          </Round>
        }
      />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        {loading ? <ActivityIndicator color={c.inkFaint} style={{ marginTop: 40 }} /> : null}

        {!loading && !book.data?.connected ? (
          <View style={{ alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingTop: 20, paddingBottom: 12 }}>
            <Users size={32} color={c.inkSoft} />
            <T style={{ fontFamily: F.medium, fontSize: TYPE.body.size, textAlign: 'center' }}>Find the people you know on Impulse</T>
            <T v="small" tone="soft" style={{ textAlign: 'center' }}>{CONTACTS_DISCLOSURE}</T>
            <Button label="Connect contacts" size="md" busy={finding} onPress={() => void connect()} style={{ marginTop: 4 }} />
          </View>
        ) : null}
        <ErrorLine>{error}</ErrorLine>

        {calls ? (
          <>
            <CallBar />
            <Card>
              <Row icon={<Phone size={20} color={c.ink} />} label="Call Impulse" sub="Talk to your own Impulse." onPress={() => call()} />
            </Card>
          </>
        ) : null}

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

        {!loading ? (
          <>
            <Heading>Your trusted network</Heading>
            {trusted.length ? (
              <Card>
                {trusted.map((p) => (
                  <Person key={p.connectionId} name={p.name} phone={p.phone}>
                    {/* A round call button, not words: two worded buttons left no room for the person's name. */}
                    {calls ? <Round label={CALL_THEIR} size={38} onPress={() => call({ userId: p.userId, name: p.name })}><Phone size={18} color={c.ink} /></Round> : null}
                    <Small label="Remove" busy={working === `r${p.userId}`} onPress={() => void act(`r${p.userId}`, `/connections/${p.connectionId}/remove`, { userId: p.userId })} />
                  </Person>
                ))}
              </Card>
            ) : (
              <T v="small" tone="soft" style={{ marginLeft: 8 }}>Nobody yet. When someone you trust is here, your Impulse and theirs can settle plans between them.</T>
            )}
          </>
        ) : null}

        {book.data?.connected ? (
          <>
            <View style={{ marginTop: 8, marginLeft: 8, gap: 2 }}>
              <T accessibilityRole="header" style={{ fontFamily: F.semi, fontSize: 17 }}>People you know on Impulse</T>
              <T v="small" tone="soft">Adding sends a request, so your Impulse and theirs can work together.</T>
            </View>
            <Card>
              {finding ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 58, paddingHorizontal: 20 }}>
                  <ActivityIndicator color={c.inkFaint} />
                  <T tone="soft">Finding people you know</T>
                </View>
              ) : null}
              {known.map((p) => (
                <Person key={p.phone} name={p.name} phone={p.phone}>
                  {p.state === 'asked' ? <T v="small" tone="faint">Asked</T> : <Small label="Add" strong busy={working === `k${p.phone}`} onPress={() => void act(`k${p.phone}`, '/contacts/add', { phone: p.phone })} />}
                </Person>
              ))}
              {!finding && !known.length ? <View style={{ minHeight: 58, justifyContent: 'center', paddingHorizontal: 20 }}><T tone="soft">Nobody else from your contacts is here yet.</T></View> : null}
            </Card>

            {some.data?.items.length ? (
              <>
                <Heading>Invite your contacts</Heading>
                <Card>
                  {some.data.items.map((p) => (
                    <Person key={p.phone} name={p.name} phone={p.phone}>
                      <Small label="Invite" onPress={() => invite(p)} />
                    </Person>
                  ))}
                  <Pressable accessibilityRole="button" onPress={() => router.push('/contacts')} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 58, paddingHorizontal: 20, opacity: pressed ? 0.6 : 1 })}>
                    <View style={{ width: 40, alignItems: 'center' }}><Ellipsis size={20} color={c.inkSoft} /></View>
                    <T>{`See all ${book.data.total} contacts`}</T>
                  </Pressable>
                </Card>
              </>
            ) : null}
          </>
        ) : null}

        {blocked.length ? (
          <>
            <Heading>Blocked</Heading>
            <Card>
              {blocked.map((p) => (
                <Person key={p.connectionId} name={p.name} phone={p.phone}>
                  <Small label="Unblock" busy={working === `u${p.userId}`} onPress={() => void act(`u${p.userId}`, `/connections/${p.connectionId}/unblock`, { userId: p.userId })} />
                </Person>
              ))}
            </Card>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  )
}

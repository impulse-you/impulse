// Download my data: everything Impulse keeps for the person, in one file. Asking prepares it, which takes a
// while, and Impulse says when it is ready. Downloading it takes a code sent to their phone, so only they can.
// The file opens in the phone's browser, which keeps it in Downloads.
import { useEffect, useState } from 'react'
import { ActivityIndicator, Linking, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft } from 'lucide-react-native'
import { size as fileSize } from '@shared/chat'
import { api, reason } from '@/lib/api'
import { exportState, type ExportView } from '@/lib/export-rules'
import { fileDate } from '@/lib/lines'
import { onLive, startLive } from '@/lib/live'
import { Button, ErrorLine, Field, Screen, T } from '@/ui/kit'
import { Card, SheetTop } from '@/ui/rows'
import { F, useTheme } from '@/theme'
import { TYPE } from '@shared/tokens'

export default function Export() {
  const { c } = useTheme()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['exports'], queryFn: () => api<{ current: ExportView | null }>('/me/exports') })
  // The server says when one becomes ready or fails, on the same stream that carries chat changes.
  useEffect(() => {
    const stop = startLive()
    const off = onLive((e) => (e.t === 'exports' || e.t === 'ready' ? void qc.invalidateQueries({ queryKey: ['exports'] }) : undefined))
    return () => {
      off()
      stop()
    }
  }, [qc])
  const current = list.data?.current
  const state = exportState(current)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [via, setVia] = useState<string>()
  const [code, setCode] = useState('')

  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await f()
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  const ask = () => run(async () => {
    await api('/me/exports', {})
    await qc.invalidateQueries({ queryKey: ['exports'] })
  })
  const sendCode = () => run(async () => {
    const r = await api<{ via: string }>(`/me/exports/${current!.id}/code`, {})
    setVia(r.via)
    setCode('')
  })
  const download = (value: string) => run(async () => {
    const r = await api<{ url: string }>(`/me/exports/${current!.id}/download`, { code: value })
    setVia(undefined)
    setCode('')
    await Linking.openURL(r.url)
  })

  return (
    <Screen edges={['top']}>
      <SheetTop title="Download my data" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <T v="small" tone="soft" style={{ paddingHorizontal: 8 }}>Everything Impulse keeps for you, in one file you can open on any computer. Once it is ready, you can download it for 7 days.</T>
        <Card>
          <View style={{ padding: 20, gap: 12 }}>
            {list.isLoading ? <ActivityIndicator color={c.inkFaint} /> : null}
            {list.isError ? <T tone="soft">Your exports could not be loaded. Check your connection and try again.</T> : null}
            {list.data && state === 'none' ? (
              <>
                <T tone="soft">You have no export waiting.</T>
                <Button label="Request export" size="md" busy={busy} onPress={() => void ask()} />
              </>
            ) : null}
            {state === 'preparing' ? (
              <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                <ActivityIndicator color={c.inkFaint} />
                <View style={{ flex: 1 }}>
                  <T style={{ fontFamily: F.medium }}>Preparing your export</T>
                  <T v="small" tone="soft">Impulse will message you when it is ready. You can leave this screen.</T>
                </View>
              </View>
            ) : null}
            {state === 'failed' ? (
              <>
                <T tone="soft">Your export could not be prepared.</T>
                <Button label="Try again" size="md" busy={busy} onPress={() => void ask()} />
              </>
            ) : null}
            {state === 'ready' && current ? (
              <>
                <View>
                  <T style={{ fontFamily: F.medium }}>Your export is ready</T>
                  <T v="small" tone="soft">{[current.readyAt ? `Prepared ${fileDate(current.readyAt)}` : '', typeof current.size === 'number' ? fileSize(current.size) : '', current.expiresAt ? `here until ${fileDate(current.expiresAt)}` : ''].filter(Boolean).join(', ')}</T>
                </View>
                {via ? (
                  <>
                    <T v="small" tone="soft">{`Enter the 6-digit code Impulse sent ${via === 'whatsapp' ? 'on WhatsApp' : via === 'sms' ? 'by text message' : 'to your phone'}.`}</T>
                    <Field
                      value={code}
                      onChangeText={(v) => {
                        const digits = v.replace(/\D/g, '').slice(0, 6)
                        setCode(digits)
                        if (digits.length === 6 && !busy) void download(digits)
                      }}
                      placeholder="000000"
                      keyboardType="number-pad"
                      autoComplete="sms-otp"
                      maxLength={6}
                      autoFocus
                      editable={!busy}
                      accessibilityLabel="Six digit code"
                      style={{ letterSpacing: 4, fontSize: TYPE.heading.size }}
                    />
                  </>
                ) : (
                  <Button label="Download" size="md" busy={busy} onPress={() => void sendCode()} />
                )}
                <Button label="Prepare a new one" kind="quiet" size="md" disabled={busy} onPress={() => void ask()} />
              </>
            ) : null}
            <ErrorLine>{error}</ErrorLine>
          </View>
        </Card>
      </ScrollView>
    </Screen>
  )
}

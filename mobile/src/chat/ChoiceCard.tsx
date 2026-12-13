// A choice in the chat (agent/choice.ts), as Instinct's app asks "Which Leap mentor slot should I book for you?":
// each option with why, "Not yet" last, and Confirm. Drawn from the question as it stands: once answered it shows the
// pick and takes no other. The pick is the go-ahead for that option alone.
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { F, ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { RADIUS } from '@shared/tokens'

interface Choice { id: string; text: string; options: Array<{ label: string; reason?: string }>; answered: boolean; chose?: number | null }

export function ChoiceCard({ id }: { id: string }) {
  const { c, dark } = useTheme()
  const qc = useQueryClient()
  const choice = useQuery({ queryKey: ['choice', id], queryFn: () => api<Choice>(`/questions/${encodeURIComponent(id)}`) })
  // -1 is "Not yet".
  const [picked, setPicked] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const v = choice.data
  if (!v) return null
  const chosen = v.answered ? (v.chose ?? -1) : picked
  const rows = [...v.options.map((o, n) => ({ n, label: o.label, reason: o.reason })), { n: -1, label: 'Not yet', reason: undefined }]
  const confirm = async () => {
    if (picked === undefined) return
    setBusy(true)
    setFailed(false)
    try {
      qc.setQueryData(['choice', id], await api<Choice>(`/questions/${encodeURIComponent(id)}`, { pick: picked === -1 ? null : picked }))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <View style={{ marginTop: 8, paddingHorizontal: 12, alignItems: 'flex-start' }}>
      <View accessibilityRole="radiogroup" style={[{ width: '88%', minWidth: 260, borderRadius: 22, backgroundColor: c.surface, padding: 16, gap: 4 }, ring(c, dark)]}>
        <T style={{ fontFamily: F.semi, marginBottom: 8 }}>{v.text}</T>
        {rows.map((r) => {
          const on = chosen === r.n
          return (
            <Pressable key={r.n} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: v.answered }} disabled={v.answered} onPress={() => setPicked(r.n)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, opacity: pressed ? 0.6 : v.answered && !on ? 0.5 : 1 })}>
              <View style={{ flex: 1 }}>
                <T>{r.label}</T>
                {r.reason ? <T v="small" tone="soft">{r.reason}</T> : null}
              </View>
              <View style={{ width: 22, height: 22, borderRadius: RADIUS.round, borderWidth: on ? 7 : 1.5, borderColor: on ? c.ink : c.inkFaint }} />
            </Pressable>
          )
        })}
        {v.answered ? (
          <T v="small" tone="soft" style={{ textAlign: 'center', marginTop: 8 }}>{v.chose === null || v.chose === undefined ? 'You said not yet.' : 'Your answer is the go-ahead for that one.'}</T>
        ) : (
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: picked === undefined || busy }} disabled={picked === undefined || busy} onPress={() => void confirm()} style={({ pressed }) => ({ marginTop: 8, height: 44, borderRadius: 22, backgroundColor: picked === undefined ? c.mist : c.ink, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
            <T v="small" style={{ fontFamily: F.semi, color: picked === undefined ? c.inkFaint : c.paper }}>{busy ? 'Sending' : 'Confirm'}</T>
          </Pressable>
        )}
        {failed ? <T v="small" tone="bad" style={{ textAlign: 'center', marginTop: 4 }}>That did not go through. Try again in a moment.</T> : null}
      </View>
    </View>
  )
}

// A task Impulse suggests, in the chat (shared/task.ts), as Instinct's app shows one: its title, why, and Hide and
// Start. Drawn from the task as it stands: once started or put away it says so, and a tap opens its own screen.
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Lightbulb } from 'lucide-react-native'
import { TASK_LABEL, type TaskView } from '@shared/task'
import { api } from '../lib/api'
import { F, ring, useTheme } from '../theme'
import { T } from '../ui/kit'
import { RADIUS } from '@shared/tokens'

export function TaskCard({ id }: { id: string }) {
  const { c, dark } = useTheme()
  const qc = useQueryClient()
  const task = useQuery({ queryKey: ['task', id], queryFn: () => api<TaskView>(`/tasks/${encodeURIComponent(id)}`) })
  const [busy, setBusy] = useState<string>()
  const t = task.data
  if (!t) return null
  const act = async (action: 'start' | 'hide') => {
    setBusy(action)
    try {
      qc.setQueryData(['task', id], await api<TaskView>(`/tasks/${encodeURIComponent(id)}`, { action }))
      await qc.invalidateQueries({ queryKey: ['tasks'] })
    } catch {
      /* the card keeps its buttons, to try again */
    } finally {
      setBusy(undefined)
    }
  }
  const button = (label: string, ink: boolean, onPress: () => void) => (
    <Pressable accessibilityRole="button" disabled={!!busy} onPress={onPress} style={({ pressed }) => ({ flex: 1, height: 44, borderRadius: 22, backgroundColor: ink ? c.ink : c.surface, borderWidth: ink ? 0 : 1, borderColor: c.line, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
      <T v="small" style={{ fontFamily: F.semi, color: ink ? c.paper : c.ink }}>{label}</T>
    </Pressable>
  )
  return (
    <View style={{ marginTop: 8, paddingHorizontal: 12, alignItems: 'flex-start' }}>
      <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/task/[id]', params: { id } })} style={[{ width: '88%', minWidth: 260, borderRadius: 22, backgroundColor: c.surface, padding: 16, gap: 12 }, ring(c, dark)]}>
        <View style={[{ width: 36, height: 36, borderRadius: RADIUS.small, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surface }, ring(c, dark)]}>
          <Lightbulb size={18} color={c.ink} />
        </View>
        <T style={{ fontFamily: F.semi }}>{t.title}</T>
        {t.why ? <T v="small" tone="soft" numberOfLines={4}>{t.why}</T> : null}
        {t.can.start ? (
          <View style={{ flexDirection: 'row', gap: 12, marginTop: 4 }}>
            {button('Hide', false, () => void act('hide'))}
            {button(busy === 'start' ? 'Starting' : 'Start', true, () => void act('start'))}
          </View>
        ) : (
          <T v="small" tone="faint">{TASK_LABEL[t.status]}</T>
        )}
      </Pressable>
    </View>
  )
}

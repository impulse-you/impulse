// One task's screen (R2.22), as Instinct's: why it matters and when Impulse noticed it, the steps it suggests,
// decisions and updates with where each came from, the doc it made, and Start, Remind me, Done and Hide. Starting a
// suggestion only reads and drafts: anything that spends, sends or books still asks in the chat.
import { useState } from 'react'
import { ActivityIndicator, ScrollView, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, Check, ChevronLeft, Circle, FileText, X } from 'lucide-react-native'
import { TASK_LABEL, TASK_OUTCOME, type TaskView } from '@shared/task'
import { api } from '@/lib/api'
import { openLink } from '@/lib/open'
import { Button, Screen, T } from '@/ui/kit'
import { Card, Row, SheetTop } from '@/ui/rows'
import { F, useTheme } from '@/theme'
import { RADIUS, TYPE } from '@shared/tokens'

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <T v="small" tone="soft" accessibilityRole="header" style={{ fontFamily: F.medium }}>{title}</T>
      {children}
    </View>
  )
}

export default function Task() {
  const { c } = useTheme()
  const qc = useQueryClient()
  const { id } = useLocalSearchParams<{ id: string }>()
  const task = useQuery({ queryKey: ['task', id], queryFn: () => api<TaskView>(`/tasks/${encodeURIComponent(String(id))}`) })
  const [busy, setBusy] = useState<string>()
  const [said, setSaid] = useState<string>()
  const act = async (action: 'start' | 'hide' | 'done' | 'remind', after: string) => {
    setBusy(action)
    try {
      qc.setQueryData(['task', id], await api<TaskView>(`/tasks/${encodeURIComponent(String(id))}`, { action }))
      await qc.invalidateQueries({ queryKey: ['tasks'] })
      setSaid(after)
    } catch {
      setSaid('That did not go through. Try again in a moment.')
    } finally {
      setBusy(undefined)
    }
  }
  const t = task.data
  return (
    <Screen edges={['top']}>
      <SheetTop title={t ? TASK_LABEL[t.status] : undefined} onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40, gap: 24 }}>
        {task.isLoading ? <ActivityIndicator color={c.inkFaint} style={{ marginTop: 32 }} /> : null}
        {task.isError ? <T tone="soft" style={{ textAlign: 'center', padding: 24 }}>This task could not be loaded. Check your connection.</T> : null}
        {t ? (
          <>
            <View style={{ gap: 8 }}>
              <T accessibilityRole="header" style={{ fontFamily: F.semi, fontSize: TYPE.heading.size, lineHeight: 30 }}>{t.title}</T>
              {t.why ? <T tone="soft">{t.why}</T> : null}
              {t.noticedAt ? <T v="small" tone="faint">Noticed {when(t.noticedAt)}</T> : null}
            </View>
            {/* What it came to, or what it waits for: a task made before task pages has nothing else to show. */}
            {t.result ? <Part title={t.status === 'failed' ? TASK_OUTCOME.failed : TASK_OUTCOME.done}><T>{t.result}</T></Part> : null}
            {t.waitingFor ? <Part title={TASK_OUTCOME.waiting}><T>{t.waitingFor}</T></Part> : null}
            {t.steps.length ? (
              <Part title="Suggested steps">
                {t.steps.map((s, k) => (
                  <View key={k} style={{ flexDirection: 'row', gap: 12 }}>
                    <Circle size={16} color={c.inkFaint} style={{ marginTop: 4 }} />
                    <T style={{ flex: 1 }}>{s.text}</T>
                  </View>
                ))}
              </Part>
            ) : null}
            {t.updates.length ? (
              <Part title="Decisions and updates">
                {t.updates.map((u, k) => (
                  <View key={k} style={{ gap: 2 }}>
                    <T>{u.text}</T>
                    <T v="small" tone="faint">{u.source?.label ?? when(u.at)}</T>
                  </View>
                ))}
              </Part>
            ) : null}
            {t.doc ? (
              <Part title="Resources">
                <Card>
                  <Row icon={<FileText size={20} color={c.ink} />} label={t.doc.title} value="Document" onPress={() => openLink(t.doc!.url ?? '')} />
                </Card>
              </Part>
            ) : null}
            {t.offer && t.can.start ? <T tone="soft" style={{ backgroundColor: c.mist, borderRadius: RADIUS.card, padding: 16 }}>{t.offer}</T> : null}
            <View style={{ gap: 12 }}>
              {t.can.start ? <Button label="Start task" busy={busy === 'start'} onPress={() => void act('start', 'Started. Impulse will report back in the chat.')} /> : null}
              {t.can.remind ? <Button label="Remind me" kind="outline" size="md" icon={<Bell size={18} color={c.ink} />} busy={busy === 'remind'} onPress={() => void act('remind', 'Impulse will remind you in the morning.')} /> : null}
              {t.can.done ? <Button label="Done" kind="outline" size="md" icon={<Check size={18} color={c.ink} />} busy={busy === 'done'} onPress={() => void act('done', 'Marked as done.')} /> : null}
              {t.can.hide ? <Button label="Hide" kind="quiet" size="md" icon={<X size={18} color={c.ink} />} busy={busy === 'hide'} onPress={() => void act('hide', 'Put away.')} /> : null}
              {said ? <T v="small" tone="soft" accessibilityLiveRegion="polite" style={{ textAlign: 'center' }}>{said}</T> : null}
            </View>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  )
}

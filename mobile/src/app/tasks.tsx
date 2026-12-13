// The tasks list (R2.22), as Instinct's app shows it: what is under way, then what Impulse suggests, then what is
// finished, each with where it stands and the doc made for it. A row opens the task's own screen. The words come
// from ../shared/task.ts, as on the web.
import { ActivityIndicator, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronLeft, Circle, CircleDashed, CircleDot } from 'lucide-react-native'
import { TASK_LABEL, taskGroup, type TaskRow, type TaskStatus } from '@shared/task'
import { api } from '@/lib/api'
import { Screen, T } from '@/ui/kit'
import { Card, Heading, Row, SheetTop } from '@/ui/rows'
import { useTheme } from '@/theme'

function TaskMark({ status }: { status: TaskStatus }) {
  const { c } = useTheme()
  if (status === 'running') return <CircleDashed size={20} color={c.ink} />
  if (status === 'waiting_on_user') return <CircleDot size={20} color={c.ink} />
  if (status === 'done') return <Check size={20} color={c.good} />
  return <Circle size={20} color={c.inkFaint} />
}

const GROUPS = [
  { id: 'important', title: 'Under way', empty: 'Nothing under way right now.' },
  { id: 'suggested', title: 'Suggested', empty: 'Impulse has nothing to suggest yet.' },
  { id: 'finished', title: 'Finished', empty: '' },
] as const

export default function Tasks() {
  const { c } = useTheme()
  const list = useQuery({ queryKey: ['tasks'], queryFn: () => api<{ items: TaskRow[] }>('/tasks') })
  const items = list.data?.items ?? []
  return (
    <Screen edges={['top']}>
      <SheetTop title="Tasks" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 12 }}>
        {list.isLoading ? <ActivityIndicator color={c.inkFaint} style={{ marginTop: 32 }} /> : null}
        {list.isError ? <T tone="soft" style={{ textAlign: 'center', padding: 24 }}>Your tasks could not be loaded. Check your connection.</T> : null}
        {list.data
          ? GROUPS.map((g) => {
              const rows = items.filter((t) => taskGroup(t.status) === g.id)
              if (!rows.length && !g.empty) return null
              return (
                <View key={g.id} style={{ gap: 12 }}>
                  <Heading>{rows.length ? `${g.title} · ${rows.length}` : g.title}</Heading>
                  {rows.length ? (
                    <Card>
                      {rows.map((t) => (
                        <Row key={t.id} icon={<TaskMark status={t.status} />} label={t.title} sub={[TASK_LABEL[t.status], t.doc ? t.doc.title : t.line].filter(Boolean).join(' · ')} onPress={() => router.push({ pathname: '/task/[id]', params: { id: t.id } })} />
                      ))}
                    </Card>
                  ) : (
                    <T tone="soft" style={{ paddingHorizontal: 8 }}>{g.empty}</T>
                  )}
                </View>
              )
            })
          : null}
      </ScrollView>
    </Screen>
  )
}

// The tasks page and a task's own page (R2.22), as Instinct's: what is under way first, then what Impulse suggests,
// each row with where it stands and the doc made for it; a task's page with why it matters, when it was noticed, the
// steps suggested, decisions and updates with their sources, and Start, Remind me, Done and Hide. The words and the
// shape come from shared/task.ts, which the app and the server's read-only page use too. A reply goes in the person's
// app, never in a chat on the web (AGENTS: flows on the web lead to their app).
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouter, useRouterState } from '@tanstack/react-router'
import { ArrowLeft, Bell, Check, ChevronLeft, ChevronRight, Circle, CircleDashed, CircleDot, FileText, X } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, Empty, Section } from '@/components/ui/card'
import { LoadError } from '@/components/ui/misc'
import { attempt } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { habits } from '@/lib/habits'
import { TASK_LABEL, TASK_OUTCOME, taskGroup, type TaskRow, type TaskStatus, type TaskView } from '../../../shared/task'

/** A state's mark, as a ring that says at a glance whether it works, waits or is done. */
function Mark({ status }: { status: TaskStatus }) {
  const cls = 'size-5 shrink-0'
  if (status === 'running') return <CircleDashed className={`${cls} animate-[spin_6s_linear_infinite] text-ink`} aria-hidden />
  if (status === 'waiting_on_user') return <CircleDot className={`${cls} text-ink`} aria-hidden />
  if (status === 'done') return <Check className={`${cls} text-good`} aria-hidden />
  return <Circle className={`${cls} text-ink-faint`} aria-hidden />
}

const when = (iso: string) => new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))

function TaskLine({ t }: { t: TaskRow }) {
  return (
    <Link to="/t/$id" params={{ id: t.id }} state={{ fromTasks: true } as never} className="flex min-h-14 items-start gap-3 px-4 py-3 transition-colors hover:bg-mist active:bg-mist">
      <span className="mt-0.5"><Mark status={t.status} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body/[inherit] font-medium">{t.title}</span>
        <span className="block truncate text-small text-ink-soft">{[TASK_LABEL[t.status], t.line].filter(Boolean).join(' · ')}</span>
        {t.doc ? (
          <span className="mt-2 inline-flex items-center gap-1.5 rounded-card bg-mist px-2.5 py-1.5 text-fine text-ink-soft"><FileText className="size-3.5" aria-hidden />{t.doc.title}</span>
        ) : null}
      </span>
      <ChevronRight className="mt-0.5 size-4 shrink-0 text-ink-faint" aria-hidden />
    </Link>
  )
}

export function TasksPage() {
  useTitle('Tasks')
  const list = useQuery({ queryKey: ['tasks'], queryFn: () => api<{ items: TaskRow[] }>('/tasks') })
  const items = list.data?.items ?? []
  const groups = [
    { id: 'important', title: 'Under way', empty: 'Nothing under way right now.' },
    { id: 'suggested', title: 'Suggested', empty: 'Impulse has nothing to suggest yet.' },
    { id: 'finished', title: 'Finished', empty: 'Nothing finished yet.' },
  ] as const
  return (
    <div className="space-y-10">
      <h1 className="font-serif text-title max-sm:sr-only">Tasks</h1>
      {list.isError && !list.data ? <LoadError what="your tasks" retry={() => void list.refetch()} busy={list.isFetching} /> : null}
      {list.isPending ? <RowsSkeleton /> : groups.map((g) => {
        const rows = items.filter((t) => taskGroup(t.status) === g.id)
        if (g.id === 'finished' && !rows.length) return null
        return (
          <Section key={g.id} title={`${g.title}${rows.length ? ` · ${rows.length}` : ''}`}>
            {rows.length ? <Card className="divide-y divide-line overflow-hidden p-0">{rows.map((t) => <TaskLine key={t.id} t={t} />)}</Card> : <Empty>{g.empty}</Empty>}
          </Section>
        )
      })}
    </div>
  )
}

/** The way back to the tasks list: Back itself when the list is beneath, else the list in this page's place. */
function BackToTasks() {
  const router = useRouter()
  const fromList = useRouterState({ select: (s) => !!(s.location.state as { fromTasks?: boolean }).fromTasks })
  const Icon = habits() === 'ios' ? ChevronLeft : ArrowLeft
  return (
    <Link
      to="/tasks"
      replace
      aria-label="Back to Tasks"
      className="grid size-10 shrink-0 place-items-center rounded-full text-ink transition-colors hover:bg-mist active:bg-mist"
      onClick={(e) => {
        if (!fromList || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        router.history.back()
      }}
    >
      <Icon className="size-6" aria-hidden />
    </Link>
  )
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-small font-medium text-ink-soft">{title}</h2>
      {children}
    </section>
  )
}

export function TaskPage({ id }: { id: string }) {
  const qc = useQueryClient()
  const task = useQuery({ queryKey: ['task', id], queryFn: () => api<TaskView>(`/tasks/${encodeURIComponent(id)}`) })
  useTitle(task.data?.title ?? 'Task')
  const act = (action: 'start' | 'hide' | 'done' | 'remind', said: string) =>
    attempt(async () => {
      const next = await api<TaskView>(`/tasks/${encodeURIComponent(id)}`, { action })
      qc.setQueryData(['task', id], next)
      await qc.invalidateQueries({ queryKey: ['tasks'] })
    }, said)
  const t = task.data
  return (
    <div className="space-y-6">
      <div className="-ml-2.5 flex items-center gap-1">
        <BackToTasks />
        <span className="text-small text-ink-soft">{t ? TASK_LABEL[t.status] : ''}</span>
      </div>
      {task.isError && !t ? <LoadError what="this task" retry={() => void task.refetch()} busy={task.isFetching} /> : null}
      {task.isPending ? <RowsSkeleton /> : null}
      {t ? (
        <article className="space-y-7">
          <header className="space-y-2">
            <h1 className="font-serif text-heading sm:text-title">{t.title}</h1>
            {t.why ? <p className="leading-relaxed text-ink-soft">{t.why}</p> : null}
            {t.noticedAt ? <p className="text-fine text-ink-faint">Noticed {when(t.noticedAt)}</p> : null}
          </header>
          {/* What it came to, or what it waits for: a task made before task pages has nothing else to show. */}
          {t.result ? <Part title={t.status === 'failed' ? TASK_OUTCOME.failed : TASK_OUTCOME.done}><p className="whitespace-pre-line leading-relaxed">{t.result}</p></Part> : null}
          {t.waitingFor ? <Part title={TASK_OUTCOME.waiting}><p className="whitespace-pre-line leading-relaxed">{t.waitingFor}</p></Part> : null}
          {t.steps.length ? (
            <Part title="Suggested steps">
              <ul className="space-y-2">{t.steps.map((s, k) => <li key={k} className="flex gap-3"><Circle className="mt-1 size-4 shrink-0 text-ink-faint" aria-hidden /><span>{s.text}</span></li>)}</ul>
            </Part>
          ) : null}
          {t.updates.length ? (
            <Part title="Decisions and updates">
              <ul className="space-y-3">
                {t.updates.map((u, k) => (
                  <li key={k}>
                    <div>{u.text}</div>
                    {/* A source says its own day ("Gmail, Dec 9"); a line of Impulse's own says when it was written. */}
                    <div className="text-fine text-ink-faint">{u.source?.label ?? when(u.at)}</div>
                  </li>
                ))}
              </ul>
            </Part>
          ) : null}
          {t.doc ? (
            <Part title="Resources">
              <a href={t.doc.url ?? `/p/${t.doc.id}`} className="flex items-center gap-3 rounded-card bg-surface px-4 py-3 ring-1 ring-line transition-colors hover:bg-mist">
                <FileText className="size-5 shrink-0 text-ink-soft" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{t.doc.title}</span>
                <span className="text-fine text-ink-faint">Document</span>
              </a>
            </Part>
          ) : null}
          {t.offer && t.can.start ? <p className="rounded-card bg-mist px-4 py-3 text-small leading-relaxed text-ink-soft">{t.offer}</p> : null}
          <div className="flex flex-wrap gap-2">
            {t.can.start ? <Button onClick={() => void act('start', 'Started. Impulse will report back in your chat.')}>Start task</Button> : null}
            {t.can.remind ? <Button variant="outline" onClick={() => void act('remind', 'Impulse will remind you in the morning.')}><Bell aria-hidden />Remind me</Button> : null}
            {t.can.done ? <Button variant="outline" onClick={() => void act('done', 'Marked as done.')}><Check aria-hidden />Done</Button> : null}
            {t.can.hide ? <Button variant="ghost" onClick={() => void act('hide', 'Put away.')}><X aria-hidden />Hide</Button> : null}
          </div>
          <p className="text-small text-ink-faint">To add to it or change it, write to Impulse in your app.</p>
        </article>
      ) : null}
    </div>
  )
}

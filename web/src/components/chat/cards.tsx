// The two cards the web chat draws in place of a message's words (shared/chat.ts): a choice, with each option and
// why, "Not yet" and Confirm (agent/choice.ts); and a task Impulse suggests, with Hide and Start (shared/task.ts).
// Each is drawn from what is true now, so an answered choice shows its pick and a started task says so.
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Lightbulb } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { attempt } from '@/components/ui/toast'
import { TASK_LABEL, type TaskView } from '../../../../shared/task'

interface Choice { id: string; text: string; options: Array<{ label: string; reason?: string }>; answered: boolean; chose?: number | null }

export function ChoiceCard({ id }: { id: string }) {
  const qc = useQueryClient()
  const choice = useQuery({ queryKey: ['choice', id], queryFn: () => api<Choice>(`/questions/${encodeURIComponent(id)}`) })
  const [picked, setPicked] = useState<number>()
  const [busy, setBusy] = useState(false)
  const v = choice.data
  if (!v) return null
  const chosen = v.answered ? (v.chose ?? -1) : picked
  const rows = [...v.options.map((o, n) => ({ n, label: o.label, reason: o.reason })), { n: -1, label: 'Not yet', reason: undefined as string | undefined }]
  const confirm = () => {
    if (picked === undefined) return
    setBusy(true)
    void attempt(async () => qc.setQueryData(['choice', id], await api<Choice>(`/questions/${encodeURIComponent(id)}`, { pick: picked === -1 ? null : picked }))).finally(() => setBusy(false))
  }
  return (
    <fieldset className="w-[20rem] max-w-full space-y-1 rounded-card bg-surface p-4 text-ink ring-1 ring-line">
      <legend className="sr-only">{v.text}</legend>
      <p className="mb-2 font-medium">{v.text}</p>
      {rows.map((r) => (
        <label key={r.n} className={cn('flex cursor-pointer items-center gap-3 rounded-card px-1 py-2', v.answered && chosen !== r.n ? 'opacity-50' : '', v.answered ? 'cursor-default' : 'hover:bg-mist')}>
          <span className="min-w-0 flex-1">
            <span className="block">{r.label}</span>
            {r.reason ? <span className="block text-small text-ink-soft">{r.reason}</span> : null}
          </span>
          <input type="radio" name={`choice-${id}`} className="size-5 accent-[var(--color-ink)]" checked={chosen === r.n} disabled={v.answered} onChange={() => setPicked(r.n)} />
        </label>
      ))}
      {v.answered ? (
        <p className="pt-1 text-center text-small text-ink-soft">{v.chose === null || v.chose === undefined ? 'You said not yet.' : 'Your answer is the go-ahead for that one.'}</p>
      ) : (
        <button type="button" disabled={picked === undefined || busy} onClick={confirm} className="mt-2 h-11 w-full rounded-full bg-ink text-small font-medium text-paper disabled:bg-mist disabled:text-ink-faint">
          {busy ? 'Sending' : 'Confirm'}
        </button>
      )}
    </fieldset>
  )
}

export function TaskCard({ id }: { id: string }) {
  const qc = useQueryClient()
  const task = useQuery({ queryKey: ['task', id], queryFn: () => api<TaskView>(`/tasks/${encodeURIComponent(id)}`) })
  const [busy, setBusy] = useState(false)
  const t = task.data
  if (!t) return null
  const act = (action: 'start' | 'hide') => {
    setBusy(true)
    void attempt(async () => {
      qc.setQueryData(['task', id], await api<TaskView>(`/tasks/${encodeURIComponent(id)}`, { action }))
      await qc.invalidateQueries({ queryKey: ['tasks'] })
    }).finally(() => setBusy(false))
  }
  return (
    <div className="w-[20rem] max-w-full space-y-2.5 rounded-card bg-surface p-4 text-ink ring-1 ring-line">
      <span className="grid size-9 place-items-center rounded-card ring-1 ring-line" aria-hidden><Lightbulb className="size-[18px]" /></span>
      <Link to="/t/$id" params={{ id }} className="block font-medium hover:underline">{t.title}</Link>
      {t.why ? <p className="line-clamp-4 text-small text-ink-soft">{t.why}</p> : null}
      {t.can.start ? (
        <div className="flex gap-2 pt-1">
          <button type="button" disabled={busy} onClick={() => act('hide')} className="h-11 flex-1 rounded-full text-small font-medium ring-1 ring-line hover:bg-mist">Hide</button>
          <button type="button" disabled={busy} onClick={() => act('start')} className="h-11 flex-1 rounded-full bg-ink text-small font-medium text-paper">Start</button>
        </div>
      ) : (
        <p className="text-small text-ink-faint">{TASK_LABEL[t.status]}</p>
      )}
    </div>
  )
}

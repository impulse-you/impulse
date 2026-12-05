// What Impulse keeps about the person, in Settings: every reminder and routine it has scheduled, and what it
// remembers about them and the house rules it follows, and a download of all of it. Each one can be deleted
// here, the same as asking in chat. The words for a schedule come from the server (src/schedule/list.ts), so this list and what Impulse
// says in chat never disagree.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, CalendarClock, ChevronDown, Eye, MapPin, Newspaper, Repeat, Send, Sparkles, Trash2 } from 'lucide-react'
import { ApiError, api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section, Tag } from '@/components/ui/card'
import { Confirm } from '@/components/ui/dialog'
import { LoadError } from '@/components/ui/misc'
import { attempt, reason, toast } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'
import { groupNotes, noteView, type Note } from '@/lib/your-data'

export interface Scheduled {
  id: string
  kind: string
  label: string
  title: string
  detail: string
  next: string | null
  byImpulse: boolean
}

const ICONS: Record<string, typeof Bell> = { reminder: Bell, cron: Repeat, watch: Eye, follow_up: Send, brief: Newspaper, place: MapPin, anticipate: Sparkles }

/** "Reminders and routines": what Impulse will do on its own, and when. */
export function RemindersSection() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['schedules'], queryFn: () => api<{ schedules: Scheduled[] }>('/schedules') })
  const [removing, setRemoving] = useState<Scheduled>()
  return (
    <>
      <Section title="Reminders and routines" description="Everything Impulse has scheduled for you, soonest first.">
        {list.data ? (
          list.data.schedules.length ? (
            list.data.schedules.map((s) => {
              const Icon = ICONS[s.kind] ?? CalendarClock
              return (
                <Row key={s.id} icon={<Icon />} title={<>{s.title}<Tag>{s.label}</Tag></>} detail={s.detail}>
                  <Button size="icon" variant="ghost" className="size-10" aria-label={`Delete ${s.title}`} onClick={() => setRemoving(s)}>
                    <Trash2 aria-hidden />
                  </Button>
                </Row>
              )
            })
          ) : (
            <Empty>Nothing scheduled. Ask Impulse to remind you of something, or to do something every week.</Empty>
          )
        ) : list.isError ? (
          <div className="p-3"><LoadError what="your reminders" retry={() => void list.refetch()} busy={list.isFetching} /></div>
        ) : (
          <RowsSkeleton rows={2} bare />
        )}
      </Section>
      <Confirm
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(undefined)}
        // Named by its kind, with its own words quoted below: a title can itself be a question ("…on Friday?").
        title={`Delete this ${removing?.kind === 'place' ? 'place reminder' : removing && removing.label !== 'Scheduled' ? removing.label.toLowerCase() : 'schedule'}?`}
        description={`“${removing?.title ?? ''}” stops for good and won't go off again. You can always ask Impulse for a new one.`}
        action="Delete"
        onConfirm={async () => {
          if (removing && (await attempt(() => api(`/schedules/${removing.id}`, undefined, 'DELETE'), 'Deleted'))) await qc.invalidateQueries({ queryKey: ['schedules'] })
        }}
      />
    </>
  )
}

/** How many notes of a kind show before the rest fold away, so one long group does not bury the others. */
const SHOWN = 5

/** "What Impulse knows": what it remembers about them and the rules it follows, by kind. */
export function KnowsSection() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['memories'], queryFn: () => api<{ notes: Note[]; observed: number }>('/memories') })
  const [removing, setRemoving] = useState<Note>()
  const row = (n: Note) => {
    const v = noteView(n)
    return (
      <li key={n.id}>
        <Row title={v.title} detail={v.detail}>
          <Button size="icon" variant="ghost" className="size-10" aria-label={`Delete ${v.title}`} onClick={() => setRemoving(n)}>
            <Trash2 aria-hidden />
          </Button>
        </Row>
      </li>
    )
  }
  return (
    <>
      <Section title="What Impulse knows" description="What Impulse remembers about you and the rules it follows. Delete anything you'd rather it forgot.">
        {list.data ? (
          <>
            {list.data.notes.length ? (
              groupNotes(list.data.notes).map((g) => (
                <div key={g.kind} role="group" aria-label={g.title}>
                  <h3 className="px-4 pb-0.5 pt-3.5 text-[13px] font-medium text-ink-soft">{g.title}</h3>
                  <ul className="divide-y divide-line/70">{g.notes.slice(0, SHOWN).map(row)}</ul>
                  {g.notes.length > SHOWN ? (
                    <details className="group/more border-t border-line/70">
                      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-4 py-3 text-sm text-ink-soft [&::-webkit-details-marker]:hidden">
                        Show {g.notes.length - SHOWN} more
                        <ChevronDown className="size-4 transition-transform group-open/more:rotate-180" aria-hidden />
                      </summary>
                      <ul className="divide-y divide-line/70 border-t border-line/70">{g.notes.slice(SHOWN).map(row)}</ul>
                    </details>
                  ) : null}
                </div>
              ))
            ) : (
              <Empty>Nothing yet. Tell Impulse something to remember, like the seat you prefer or a rule to always follow.</Empty>
            )}
            {/* What it noticed in connected accounts is raw and plentiful: counted here, cleared all at once below. */}
            {list.data.observed ? (
              <Empty>Impulse also keeps {list.data.observed} {list.data.observed === 1 ? 'note' : 'notes'} from what it read in your connected accounts. Delete imported data, under Account management, removes them.</Empty>
            ) : null}
          </>
        ) : list.isError ? (
          <div className="p-3"><LoadError what="what Impulse knows" retry={() => void list.refetch()} busy={list.isFetching} /></div>
        ) : (
          <RowsSkeleton rows={3} bare />
        )}
      </Section>
      <Confirm
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(undefined)}
        title={removing?.kind === 'rule' ? 'Delete this house rule?' : 'Delete this note?'}
        description={
          removing?.kind === 'rule'
            ? "Impulse stops following it from now on. This can't be undone."
            : removing?.kind === 'pattern'
              ? "Impulse forgets this habit and won't pick it up again. This can't be undone."
              : "Impulse forgets it from now on. This can't be undone."
        }
        action="Delete"
        onConfirm={async () => {
          if (removing && (await attempt(() => api(`/memories/${removing.id}`, undefined, 'DELETE'), 'Deleted'))) await qc.invalidateQueries({ queryKey: ['memories'] })
        }}
      />
    </>
  )
}

/**
 * Asks for the file and hands it over to be kept. A refusal (too many today) comes back as a message to show.
 * On a phone the share sheet is how a file is saved (Save to Files), as Chat's photo viewer does it; a computer,
 * or a phone whose sheet will not take it, downloads it. False when they closed the sheet without saving.
 */
async function download(): Promise<boolean> {
  const r = await fetch('/api/me/export', { method: 'POST', credentials: 'same-origin' })
  if (!r.ok) {
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
    throw new ApiError(String(data.error ?? 'Something went wrong.'), r.status, data)
  }
  const name = r.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'impulse-data.json'
  const blob = await r.blob()
  const file = new File([blob], name, { type: 'application/json' })
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return true
    } catch (err) {
      if ((err as Error).name === 'AbortError') return false
      // The sheet was refused (the tap is too long ago once the file has arrived): download it instead.
    }
  }
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.append(a)
  a.click()
  a.remove()
  // The browser has taken the file by the next tick; the copy in memory can go a little after.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return true
}

/** "Download your data": everything Impulse keeps, as one file, in one tap. */
export function DownloadRow() {
  const [busy, setBusy] = useState(false)
  return (
    <Row title="Download your data" detail="Notes, rules, reminders and pages in one file. Vault items by name only.">
      <Button
        size="sm"
        variant="outline"
        aria-busy={busy}
        onClick={async () => {
          if (busy) return
          setBusy(true)
          try {
            if (await download()) toast('Downloaded')
          } catch (err) {
            toast(reason(err), 'bad')
          }
          setBusy(false)
        }}
      >
        {busy ? 'Preparing…' : 'Download'}
      </Button>
    </Row>
  )
}

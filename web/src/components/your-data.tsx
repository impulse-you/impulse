// What Impulse keeps about the person, in Settings: every reminder and routine it has scheduled. Each one
// can be deleted here, the same as asking in chat. The words for each come from the server (src/schedule/list.ts),
// so this list and what Impulse says in chat never disagree.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, CalendarClock, Eye, MapPin, Newspaper, Repeat, Send, Sparkles, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section, Tag } from '@/components/ui/card'
import { Confirm } from '@/components/ui/dialog'
import { LoadError } from '@/components/ui/misc'
import { attempt } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'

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

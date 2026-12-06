// What Impulse keeps about the person, on Settings' own pages (routes/settings-pages.tsx): every reminder and
// routine it has scheduled, each deletable here the same as asking in chat, and the row that deletes what it kept
// from their connected accounts. What it remembers is not listed (as Instinct has no such page): they ask Impulse,
// or download everything. The words for a schedule come from the server (src/schedule/list.ts), so this list and
// what Impulse says in chat never disagree.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, CalendarClock, Eye, Mail, MapPin, Newspaper, Repeat, Send, Sparkles, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, Empty, Row, Tag } from '@/components/ui/card'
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

const ICONS: Record<string, typeof Bell> = { reminder: Bell, cron: Repeat, watch: Eye, follow_up: Send, brief: Newspaper, place: MapPin, anticipate: Sparkles, mail: Mail }

/** "Reminders and routines", on its page: what Impulse will do on its own, and when, soonest first. */
export function Reminders() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['schedules'], queryFn: () => api<{ schedules: Scheduled[] }>('/schedules') })
  const [removing, setRemoving] = useState<Scheduled>()
  return (
    <>
      <Card className="divide-y divide-line/70">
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
      </Card>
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

/**
 * "Delete imported data", a row on Data and privacy: what Impulse kept from their connected accounts (what it
 * noticed in their mail and calendar, the orders it found there) goes, and the accounts are disconnected. It sat on
 * the What Impulse knows page until that page went (as Instinct has none).
 */
export function DeleteImportedRow() {
  const qc = useQueryClient()
  const [clearing, setClearing] = useState(false)
  return (
    <>
      <Row title="Delete imported data" detail="Removes what Impulse kept from your connected accounts and disconnects them.">
        <Button size="sm" variant="outline" aria-label="Delete imported data" onClick={() => setClearing(true)}>Delete</Button>
      </Row>
      <Confirm
        open={clearing}
        onOpenChange={setClearing}
        title="Delete imported data?"
        description="What Impulse kept from your connected accounts is removed, including what it noticed in your mail and calendar and the orders it found there. Your accounts are disconnected, and you can connect them again at any time."
        action="Delete"
        onConfirm={async () => {
          if (await attempt(() => api('/me/delete-imported', {}), 'Imported data deleted')) await qc.invalidateQueries()
        }}
      />
    </>
  )
}

// The conversation cut into the rows the list draws. A rule with nothing of the phone in it.
import { dayLabel, placeAll, type ChatItem } from '@shared/chat'
import { pendingItem, statusOf, type Pending, type Status } from './status'

export type Row =
  | { k: 'day'; key: string; label: string }
  | { k: 'msg'; key: string; item: ChatItem; first: boolean; label?: string; failed: boolean; status?: Status }

/** The conversation as rows, oldest first: each day's name (today has none), then its messages. */
export function rowsOf(items: ChatItem[], pending: Pending[], busy: boolean, now = new Date()): Row[] {
  const waiting = pending.filter((p) => !items.some((i) => i.cid === p.cid))
  const all = [...items, ...waiting.map(pendingItem)]
  const newestMine = [...all].reverse().find((i) => i.from === 'me' && i.kind !== 'note' && i.kind !== 'call')
  const rows: Row[] = []
  for (const day of placeAll(all)) {
    const label = dayLabel(day.at, now)
    if (label !== 'Today') rows.push({ k: 'day', key: `d:${day.day}`, label })
    for (const r of day.rows) {
      const failed = r.item.id.startsWith('p:') && !!waiting.find((p) => p.cid === r.item.cid)?.failed
      rows.push({ k: 'msg', key: r.item.id, item: r.item, first: r.first, failed, ...(r.label ? { label: r.label } : {}), ...(r.item === newestMine ? { status: statusOf(r.item, pending, items, busy) } : {}) })
    }
  }
  return rows
}

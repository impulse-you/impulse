// The conversation cut into the rows the list draws. A rule with nothing of the phone in it.
import { dayLabel, placeAll, topicLabel, type ChatItem, type ChatTopic } from '@shared/chat'
import { clockWords, pendingItem, statusOf, type Pending, type Status } from './status'

/** A message this long after the one before it opens with the time again. */
const GAP_MS = 60 * 60_000

export type Row =
  | { k: 'time'; key: string; day: string; time: string }
  | { k: 'msg'; key: string; item: ChatItem; first: boolean; label?: string; failed: boolean; status?: Status; /** How far what is attached has gone up, 0 to 1, while it is going up. */ progress?: number; /** The thread whose run of messages ends here, with what its line says. */ run?: { topic: ChatTopic; words: string } }

/**
 * The conversation as rows, oldest first. A small line with the day and the time opens each day, and comes again
 * before a message sent an hour or more after the one before it: no bubble carries a time of its own. In the main
 * chat (`runs`), the last message of each run of a thread's messages carries the thread, for the line under it that
 * opens the thread. A thread's own view shows none.
 */
export function rowsOf(items: ChatItem[], pending: Pending[], busy: boolean, now = new Date(), locale?: string, runs = false): Row[] {
  const waiting = pending.filter((p) => !items.some((i) => i.cid === p.cid))
  const all = [...items, ...waiting.map(pendingItem)]
  const newestMine = [...all].reverse().find((i) => i.from === 'me' && i.kind !== 'note' && i.kind !== 'call')
  const rows: Row[] = []
  for (const day of placeAll(all)) {
    const name = dayLabel(day.at, now, locale)
    let before: number | undefined
    for (const r of day.rows) {
      const t = new Date(r.item.at).getTime()
      if (before === undefined || t - before >= GAP_MS) rows.push({ k: 'time', key: `t:${r.item.id}`, day: name, time: clockWords(r.item.at, locale) })
      before = t
      const mine = r.item.id.startsWith('p:') ? waiting.find((p) => p.cid === r.item.cid) : undefined
      const failed = !!mine?.failed
      const next = all[all.indexOf(r.item) + 1]
      const words = runs && r.item.topic && next?.topic?.id !== r.item.topic.id ? topicLabel(r.item.topic) : undefined
      rows.push({ k: 'msg', key: r.item.id, item: r.item, first: r.first, failed, ...(words ? { run: { topic: r.item.topic!, words } } : {}), ...(typeof mine?.progress === 'number' && !failed ? { progress: mine.progress } : {}), ...(r.label ? { label: r.label } : {}), ...(r.item === newestMine ? { status: statusOf(r.item, pending, items, busy) } : {}) })
    }
  }
  return rows
}

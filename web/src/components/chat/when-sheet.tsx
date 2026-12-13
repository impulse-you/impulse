// A date or time tapped in a message, as WhatsApp offers it (the owner's screenshot, 2026-12-04): the phrase as the
// title, then Add to calendar, Ask Impulse to add it (Impulse's own way, as WhatsApp's "Create WhatsApp event"; only in
// the person's own chat with Impulse, so nothing is posted in a group), and Copy.
import { CalendarDays, CalendarPlus, Copy, MessageSquarePlus, X } from 'lucide-react'
import { Sheet } from '@/components/chat/sheet'
import { afterHistory } from '@/lib/back'
import type { When } from '@/lib/when'

export interface WhenTap {
  when: When
  /** The whole message, for the event's title and notes. */
  message: string
}

/** The sentence the phrase sits in, short enough for a calendar title: the one tapped, by its place in the message. */
function sentenceOf(message: string, phrase: string, place: number): string {
  const at = message.startsWith(phrase, place) ? place : Math.max(0, message.indexOf(phrase))
  const from = Math.max(...['.', '!', '?', '\n'].map((c) => message.lastIndexOf(c, at - 1))) + 1
  const ends = ['.', '!', '?', '\n'].map((c) => message.indexOf(c, at + phrase.length)).filter((i) => i >= 0)
  const s = message.slice(from, ends.length ? Math.min(...ends) : undefined).trim()
  return s.length > 80 ? s.slice(0, 79).trimEnd() + '…' : s
}

const ymd = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`

export function WhenSheet({ tap, onAsk, onClose }: { tap: WhenTap; onAsk?: (text: string) => void; onClose: () => void }) {
  const { when, message } = tap
  const title = when.text.charAt(0).toUpperCase() + when.text.slice(1)
  const addToCalendar = () => {
    const q = new URLSearchParams({ t: sentenceOf(message, when.text, when.at) })
    if (when.allDay) q.set('d', ymd(when.start))
    else {
      q.set('s', when.start.toISOString())
      if (when.end) q.set('e', when.end.toISOString())
    }
    onClose()
    // The phone's own calendar takes it from here: an iPhone shows its "add event" screen. Closing the sheet steps back
    // in history, which would cancel the file's load had it started first: it starts once that step is done (the step
    // is asked for as the sheet goes, just after this).
    const url = `/api/chat/event.ics?${q}`
    window.setTimeout(() => afterHistory(() => void (window.location.href = url)), 0)
  }
  const row = 'flex w-full items-center gap-4 px-5 py-3.5 sm:px-3 sm:py-3 sm:text-body/[inherit] text-left text-[17px] text-[var(--chat-ink)] active:bg-[var(--chat-press)]'
  return (
    <Sheet label={title} onClose={onClose}>
      {/* On a computer the picture and the close button sit in the dialog's top corners, 8 in with corners of 12, so
          they share its curve (the owner, 2026-12-05); on a phone, round as before. */}
      <div className="flex items-center gap-4 px-5 pb-3 pt-1 sm:gap-3 sm:px-0 sm:pb-1 sm:pt-0">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--chat-press)] sm:size-10 sm:rounded-card" aria-hidden>
          <CalendarDays className="size-5" strokeWidth={1.75} />
        </span>
        <h2 className="min-w-0 flex-1 truncate text-body/[inherit] font-semibold">{title}</h2>
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full text-[var(--chat-ink-soft)] ring-1 ring-[var(--chat-line)] active:bg-[var(--chat-press)] sm:rounded-card sm:ring-0" aria-label="Close">
          <X className="size-5" />
        </button>
      </div>
      <div className="mx-4 mb-2 divide-y divide-[var(--chat-line)] overflow-hidden rounded-card bg-[var(--chat-in)] sm:mx-0 sm:mb-0 sm:divide-y-0 sm:rounded-none sm:bg-transparent">
        <button type="button" className={row} onClick={addToCalendar}>
          <CalendarPlus className="size-5 shrink-0" strokeWidth={1.75} aria-hidden /> Add to calendar
        </button>
        {onAsk ? (
          <button type="button" className={row} onClick={() => (onAsk(`Please add ${when.text} to my calendar, from your message "${sentenceOf(message, when.text, when.at)}"`), onClose())}>
            <MessageSquarePlus className="size-5 shrink-0" strokeWidth={1.75} aria-hidden /> Ask Impulse to add it
          </button>
        ) : null}
        <button type="button" className={row} onClick={() => (void navigator.clipboard?.writeText(when.text), onClose())}>
          <Copy className="size-5 shrink-0" strokeWidth={1.75} aria-hidden /> Copy
        </button>
      </div>
    </Sheet>
  )
}

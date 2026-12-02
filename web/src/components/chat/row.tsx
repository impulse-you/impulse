// One chat on the list, as WhatsApp draws a row: the picture, the name, ticks and a line of the last message
// (with a small icon when it is a photo, a video, a document, a voice note or a place), "typing…" while
// Impulse works, the time, how many are unread, and the pin and mute marks. On a phone the row slides under
// the finger: to the right for Unread and Pin, to the left for Mute and Archive; a press and hold offers the
// same as a list.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Archive, ArchiveRestore, BellOff, Bell, Camera, FileText, LogOut, MailOpen, MapPin, MessageSquareDot, Mic, Pin, PinOff, Users, Video, VolumeX } from 'lucide-react'
import { dayKey, dayLabel, timeLabel } from '@/lib/chat'
import { gesture, longPress, rubber } from '@/lib/gesture'
import { tick, tickAtLift, hapticTap } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { TickMark } from '@/components/chat/bubble'
import { prefetch } from '@/lib/chat-cache'

export interface ChatRow {
  id: string
  name: string
  isGroup: boolean
  last?: { text: string; kind: string; at: string; from: string }
  unread: number
  pinned: boolean
  muted: boolean
  archived: boolean
  typing: boolean
}
export type RowAction = 'unread' | 'read' | 'pin' | 'unpin' | 'mute' | 'unmute' | 'archive' | 'unarchive' | 'leave'

/** What a row offers, in order, each with its word, picture and colour. */
export function actionsFor(c: ChatRow): { right: RowAction[]; left: RowAction[] } {
  return {
    // Shown by sliding the row to the right.
    right: [c.unread ? 'read' : 'unread', c.pinned ? 'unpin' : 'pin'],
    // Shown by sliding it to the left. The chat with Impulse cannot be archived or left: it is the app.
    left: [c.muted ? 'unmute' : 'mute', ...(c.isGroup ? ([c.archived ? 'unarchive' : 'archive'] as RowAction[]) : [])],
  }
}
export const ACTION: Record<RowAction, { label: string; icon: typeof Pin; bg: string }> = {
  unread: { label: 'Unread', icon: MessageSquareDot, bg: 'bg-[#007bfc]' },
  read: { label: 'Read', icon: MailOpen, bg: 'bg-[#007bfc]' },
  pin: { label: 'Pin', icon: Pin, bg: 'bg-[#8696a0]' },
  unpin: { label: 'Unpin', icon: PinOff, bg: 'bg-[#8696a0]' },
  mute: { label: 'Mute', icon: BellOff, bg: 'bg-[#f0a83a]' },
  unmute: { label: 'Unmute', icon: Bell, bg: 'bg-[#f0a83a]' },
  archive: { label: 'Archive', icon: Archive, bg: 'bg-[#1daa61]' },
  unarchive: { label: 'Unarchive', icon: ArchiveRestore, bg: 'bg-[#1daa61]' },
  leave: { label: 'Exit group', icon: LogOut, bg: 'bg-[#ea0038]' },
}

const when = (at: string) => (dayKey(at) === dayKey(new Date()) ? timeLabel(at) : dayLabel(at) === 'Yesterday' ? 'Yesterday' : new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'numeric', year: '2-digit' }))
const KIND_ICON: Record<string, typeof Pin> = { photo: Camera, video: Video, document: FileText, voice: Mic, location: MapPin }
const W = 76

let closeOpen: (() => void) | undefined

export function ChatListRow({ c, active, onAction, onHold }: { c: ChatRow; active?: boolean; onAction: (a: RowAction) => void; onHold: () => void }) {
  const face = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState<0 | 1 | -1>(0)
  const tx = useRef(0)
  const acts = actionsFor(c)
  const set = (x: number, animate: boolean) => {
    const el = face.current
    if (!el) return
    tx.current = x
    el.style.transition = animate ? 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    el.style.transform = x ? `translate3d(${x}px, 0, 0)` : ''
  }
  const close = () => (set(0, true), setOpen(0))

  useEffect(() => {
    const el = face.current
    if (!el) return
    let from = 0
    let armed = false
    return gesture(el, {
      axis: 'x',
      onStart: () => {
        if (closeOpen && closeOpen !== close) closeOpen()
        from = tx.current
        armed = false
      },
      onMove: (d) => {
        const max = acts.right.length * W, min = -acts.left.length * W
        const x = rubber(from + d.dx, min, max)
        set(x, false)
        // A tick as the actions come fully into view, as the phone's own lists give.
        const now = x >= max || x <= min
        if (now && !armed) tick(8)
        armed = now
      },
      onEnd: (d) => {
        const max = acts.right.length * W, min = -acts.left.length * W
        const x = from + d.dx
        const to = x > max * 0.45 || (d.vx > 0.5 && x > 12) ? 1 : x < min * 0.45 || (d.vx < -0.5 && x < -12) ? -1 : 0
        set(to === 1 ? max : to === -1 ? min : 0, true)
        setOpen(to)
        closeOpen = to ? close : undefined
      },
    })
  }, [acts.right.length, acts.left.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const act = (a: RowAction) => {
    close()
    onAction(a)
  }
  const side = (list: RowAction[], right: boolean) => (
    <div className={cn('absolute inset-y-0 flex', right ? 'right-0' : 'left-0')} aria-hidden={!open}>
      {list.map((a) => {
        const A = ACTION[a]
        return (
          <button key={a} ref={hapticTap} type="button" tabIndex={open ? 0 : -1} onClick={() => act(a)} className={cn('flex h-full flex-col items-center justify-center gap-1 text-[12px] font-medium text-white', A.bg)} style={{ width: W }}>
            <A.icon className="size-[22px]" aria-hidden />
            {A.label}
          </button>
        )
      })}
    </div>
  )
  const Icon = c.last ? KIND_ICON[c.last.kind] : undefined
  let line: ReactNode
  if (c.typing) line = <span className="text-[var(--wa-green)]">typing…</span>
  else if (c.last)
    line = (
      <span className="flex min-w-0 items-center gap-1">
        {c.last.from === 'me' && c.last.kind !== 'note' ? <span role="img" aria-label={c.typing ? 'Read' : 'Delivered'} className="inline-flex"><TickMark read={c.typing} size="list" className={c.typing ? '' : 'text-[var(--wa-meta)]'} /></span> : null}
        {Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null}
        <span className="truncate">{c.last.text}</span>
      </span>
    )
  else line = <span>{c.isGroup ? 'Group chat' : 'Your assistant'}</span>

  return (
    <li data-id={c.id} className="relative overflow-hidden bg-[var(--wa-list)]">
      {side(acts.right, false)}
      {side(acts.left, true)}
      <div ref={face} className="wa-row relative touch-pan-y bg-[var(--wa-list)]" {...longPress((_el, at) => (tickAtLift(at.x, at.y, 12), onHold()))}>
        <Link
          onPointerDown={() => prefetch(c.id)}
          to={c.id === 'impulse' ? '/chat' : '/chat/$id'}
          params={c.id === 'impulse' ? undefined : { id: c.id }}
          onClick={(e) => {
            // A row that is slid open closes on a tap, and opens nothing.
            if (tx.current) (e.preventDefault(), close())
          }}
          className={cn('flex items-center gap-3 pl-4 pr-0 active:bg-[var(--wa-sheet)]', active ? 'bg-[var(--wa-sheet)]' : '')}
          draggable={false}
        >
          <span className="size-[52px] shrink-0 overflow-hidden rounded-full bg-ink">
            {c.isGroup ? (
              <span className="flex size-full items-center justify-center bg-[var(--wa-avatar)] text-[var(--wa-avatar-ink)]">
                <Users className="size-6" aria-hidden />
              </span>
            ) : (
              <img src="/brand/impulse-icon-dark.svg" alt="" className="size-full" draggable={false} />
            )}
          </span>
          <span className="min-w-0 flex-1 border-b border-[var(--wa-line)] py-3 pr-4">
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[17px] font-medium text-[var(--wa-ink)]">{c.name}</span>
              {c.last ? <span className={cn('shrink-0 text-[13px]', c.unread ? 'font-medium text-[var(--wa-green)]' : 'text-[var(--wa-meta)]')}>{when(c.last.at)}</span> : null}
            </span>
            <span className="mt-0.5 flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 text-[15px] leading-snug text-[var(--wa-meta)]">{line}</span>
              <span className="flex shrink-0 items-center gap-1.5 text-[#8696a0]">
                {c.muted ? <VolumeX className="size-4" aria-label="Muted" /> : null}
                {c.pinned ? <Pin className="size-4 rotate-45" aria-label="Pinned" /> : null}
                {c.unread ? <span className={cn('flex h-[21px] min-w-[21px] items-center justify-center rounded-full px-1.5 text-[12px] font-semibold text-white', c.muted ? 'bg-[#8696a0]' : 'bg-[var(--wa-green)]')} aria-label={`${c.unread} unread`}>{c.unread}</span> : null}
              </span>
            </span>
          </span>
        </Link>
      </div>
    </li>
  )
}

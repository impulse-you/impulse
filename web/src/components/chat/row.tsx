// One chat on the list, as WhatsApp draws a row: the picture, the name, ticks and a line of the last message
// (with a small icon when it is a photo, a video, a document, a voice note or a place), "typing…" while
// Impulse works, the time, how many are unread, and the pin and mute marks. As WhatsApp on each phone (the
// owner's screenshots, 2026-12-03): on an iPhone the row slides under the finger, to the right for Unread and
// Pin, to the left for More and Archive, and a press and hold opens the More sheet; on Android nothing slides,
// and a press and hold selects the row (more by tapping), with the actions in a bar over the list.
import { GroupFace, ImpulseAvatar } from '@/components/chat/wa-icons'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Archive, BellOff, Bell, Camera, Check, ChevronDown, FileText, LogOut, MailCheck, MailOpen, MapPin, Mic, Pin, PinOff, Video, VolumeX } from 'lucide-react'
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import { habits } from '@/lib/habits'
import { dayKey, dayLabel, timeLabel } from '@/lib/chat'
import { gesture, longPress, rubber } from '@/lib/gesture'
import { tick, tickAtLift, hapticTap } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { TickMark } from '@/components/chat/bubble'
import { prefetch } from '@/lib/chat-cache'
import { api } from '@/lib/api'
import { attempt } from '@/components/ui/toast'
import { draftKey } from '@/lib/keys'
import { chatRoute } from '@/lib/chat-route'
import { listSettling, TAP_WAIT_MS } from '@/lib/phonecopy'

export interface ChatRow {
  id: string
  name: string
  isGroup: boolean
  picture?: string
  last?: { text: string; kind: string; at: string; from: string }
  unread: number
  pinned: boolean
  muted: boolean
  archived: boolean
  typing: boolean
  /** A group they are the only one in: exiting it deletes it. */
  alone?: boolean
}

/**
 * What exiting a group is called and what it does, asked before it is done: said once here for the list and for
 * the group's own screen. Someone alone in a group is deleting it, with everything said in it, and is told so.
 */
export function exitWords(name: string, alone: boolean): { title: string; text: string; button: string } {
  return alone
    ? { title: `Delete "${name}"?`, text: 'You are the only one in it, so exiting deletes the group and everything said in it. Its invite link stops working. This cannot be undone.', button: 'Delete group' }
    : { title: `Exit "${name}"?`, text: 'You stop getting its messages, and the others see that you left. You can come back with its invite link.', button: 'Exit group' }
}
export type RowAction = 'unread' | 'read' | 'pin' | 'unpin' | 'mute' | 'unmute' | 'archive' | 'unarchive' | 'leave' | 'more'

/** What a row's swipes show on an iPhone, as WhatsApp's: Unread and Pin to the right, More and Archive to the left. */
export function actionsFor(c: ChatRow): { right: RowAction[]; left: RowAction[] } {
  return {
    right: [c.unread ? 'read' : 'unread', c.pinned ? 'unpin' : 'pin'],
    // The chat with Impulse cannot be archived: it is the app.
    left: ['more', ...(c.isGroup ? ([c.archived ? 'unarchive' : 'archive'] as RowAction[]) : [])],
  }
}

/** An action that changes a chat's state, and what it sends to the server. */
export type StateAction = Exclude<RowAction, 'leave' | 'more'>
const PATCH: Record<StateAction, Record<string, boolean>> = { unread: { unread: true }, read: { unread: false }, pin: { pin: true }, unpin: { pin: false }, mute: { mute: true }, unmute: { mute: false }, archive: { archive: true }, unarchive: { archive: false } }

/**
 * Marks a chat read or unread, pins, mutes or archives it, from the list (a swipe, a menu, the selection bar) or from
 * the open chat (WhatsApp Web's shortcuts). The list shows it at once and the server's answer follows; the list is
 * asked for again either way, so a change the server refused does not stay on screen. `said` is told once it worked.
 */
export function useChatState(): (thread: string, a: StateAction, said?: string) => void {
  const qc = useQueryClient()
  return useCallback(
    (thread: string, a: StateAction, said?: string) => {
      qc.setQueryData<{ chats: ChatRow[] }>(['chats'], (d) => (d ? { chats: d.chats.map((x) => (x.id !== thread ? x : { ...x, ...(a === 'unread' ? { unread: Math.max(1, x.unread) } : a === 'read' ? { unread: 0 } : a === 'pin' || a === 'unpin' ? { pinned: a === 'pin' } : a === 'mute' || a === 'unmute' ? { muted: a === 'mute' } : { archived: a === 'archive' }) })) } : d))
      void attempt(() => api('/chat/state', { ...(thread === 'impulse' ? {} : { thread }), ...PATCH[a] }), said).finally(() => qc.invalidateQueries({ queryKey: ['chats'] }))
    },
    [qc],
  )
}

/** The swipe actions in Impulse's colours: the first of each side in ink, the other a softer grey. */
const GREEN = 'bg-[var(--chat-ink)] text-[var(--chat-bg)]'
const GREY = 'bg-[var(--color-ink-faint)] text-[var(--chat-bg)]'
type Glyph = (p: { className?: string }) => ReactNode
const svg = (d: ReactNode) => ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden className={className}>
    {d}
  </svg>
)
// Filled, as WhatsApp's swipe icons are.
const UnreadGlyph = svg(<><path d="M12 3.2c-5 0-9 3.5-9 7.9 0 2.3 1.1 4.4 2.9 5.8L5 20.6c-.1.4.3.7.7.5l4-1.9c.7.2 1.5.3 2.3.3 5 0 9-3.5 9-7.9 0-.6-.1-1.2-.2-1.8a5.2 5.2 0 0 1-6.9-6.3c-.6-.1-1.3-.3-1.9-.3Z" /><circle cx="18.6" cy="5.6" r="3.1" /></>)
const ReadGlyph = svg(<path d="M12 3.2c-5 0-9 3.5-9 7.9 0 2.3 1.1 4.4 2.9 5.8L5 20.6c-.1.4.3.7.7.5l4-1.9c.7.2 1.5.3 2.3.3 5 0 9-3.5 9-7.9S17 3.2 12 3.2Z" />)
const PinGlyph = svg(<path d="M15.6 2.6a1 1 0 0 1 1.4 0l4.4 4.4a1 1 0 0 1 0 1.4l-.8.8a2 2 0 0 1-2.1.5l-3 3 .4 3.1a2 2 0 0 1-.6 1.6l-1 1a1 1 0 0 1-1.4 0L9.5 15l-5 5a.9.9 0 0 1-1.3-1.3l5-5-3.4-3.4a1 1 0 0 1 0-1.4l1-1a2 2 0 0 1 1.6-.6l3.1.4 3-3a2 2 0 0 1 .5-2.1Z" />)
const UnpinGlyph = svg(<><path d="M15.6 2.6a1 1 0 0 1 1.4 0l4.4 4.4a1 1 0 0 1 0 1.4l-.8.8a2 2 0 0 1-2.1.5l-3 3 .4 3.1a2 2 0 0 1-.6 1.6l-1 1a1 1 0 0 1-1.4 0L9.5 15l-5 5a.9.9 0 0 1-1.3-1.3l5-5-3.4-3.4a1 1 0 0 1 0-1.4l1-1a2 2 0 0 1 1.6-.6l3.1.4 3-3a2 2 0 0 1 .5-2.1Z" /><path d="M3 3l18 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></>)
const MoreGlyph = svg(<><circle cx="5" cy="12" r="2.2" /><circle cx="12" cy="12" r="2.2" /><circle cx="19" cy="12" r="2.2" /></>)
const ArchiveGlyph = svg(<path d="M4 3.5h16A1.5 1.5 0 0 1 21.5 5v2A1.5 1.5 0 0 1 20 8.5H4A1.5 1.5 0 0 1 2.5 7V5A1.5 1.5 0 0 1 4 3.5ZM3.5 10h17v8.5A2.5 2.5 0 0 1 18 21H6a2.5 2.5 0 0 1-2.5-2.5V10Zm5.5 3a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2H9Z" />)
const MuteGlyph: Glyph = ({ className }) => <BellOff className={className} />
export const ACTION: Record<RowAction, { label: string; icon: Glyph; bg: string }> = {
  unread: { label: 'Unread', icon: UnreadGlyph, bg: GREEN },
  read: { label: 'Read', icon: ReadGlyph, bg: GREEN },
  pin: { label: 'Pin', icon: PinGlyph, bg: GREY },
  unpin: { label: 'Unpin', icon: UnpinGlyph, bg: GREY },
  more: { label: 'More', icon: MoreGlyph, bg: GREY },
  archive: { label: 'Archive', icon: ArchiveGlyph, bg: GREEN },
  unarchive: { label: 'Unarchive', icon: ArchiveGlyph, bg: GREEN },
  mute: { label: 'Mute', icon: MuteGlyph, bg: GREY },
  unmute: { label: 'Unmute', icon: ({ className }) => <Bell className={className} />, bg: GREY },
  leave: { label: 'Exit group', icon: ({ className }) => <LogOut className={className} />, bg: 'bg-[var(--color-danger)] text-white' },
}

const when = (at: string) => (dayKey(at) === dayKey(new Date()) ? timeLabel(at) : dayLabel(at) === 'Yesterday' ? 'Yesterday' : new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'numeric', year: '2-digit' }))
const KIND_ICON: Record<string, typeof Pin> = { photo: Camera, video: Video, document: FileText, voice: Mic, location: MapPin }
/** Each swipe action is 74 pt wide, as WhatsApp's. */
const W = 74

let closeOpen: (() => void) | undefined

export function ChatListRow({ c, active, onAction, onHold, onLeave, selected, selecting }: { c: ChatRow; active?: boolean; onAction: (a: RowAction) => void; onHold: () => void; onLeave?: () => void; selected?: boolean; selecting?: boolean }) {
  const navigate = useNavigate()
  const ios = habits() === 'ios'
  // On a computer, as WhatsApp Web: hovering a row shows an arrow, and it (or a right-click) opens the row's menu.
  const web = habits() === 'web'
  const [menu, setMenu] = useState(false)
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
    // WhatsApp on Android has no swipes on its list: a press and hold selects instead.
    if (!el || !ios) return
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
  }, [acts.right.length, acts.left.length, ios]) // eslint-disable-line react-hooks/exhaustive-deps

  const act = (a: RowAction) => {
    close()
    if (a === 'more') onHold()
    else onAction(a)
  }
  const side = (list: RowAction[], right: boolean) => (
    // Hidden under the row until it is swiped open, they take no touches: a tap on the row's picture or name reached
    // Unread or Pin underneath (the owner's recording, 2026-12-05).
    <div className={cn('absolute inset-y-0 flex', right ? 'right-0' : 'left-0', open ? '' : 'pointer-events-none')} aria-hidden={!open}>
      {list.map((a) => {
        const A = ACTION[a]
        return (
          <button key={a} ref={hapticTap} type="button" tabIndex={open ? 0 : -1} onClick={() => act(a)} className={cn('flex h-full flex-col items-center justify-center gap-[7px] text-[15px]', A.bg)} style={{ width: W }}>
            <A.icon className="size-[25px]" />
            {A.label}
          </button>
        )
      })}
    </div>
  )
  const Icon = c.last ? KIND_ICON[c.last.kind] : undefined
  let line: ReactNode
  // What was left unsent shows first, as WhatsApp marks a draft (never while that chat is open).
  const draft = !active ? (() => { try { return localStorage.getItem(draftKey(c.id))?.trim() } catch { return undefined } })() : undefined
  if (c.typing) line = <span className="italic text-[var(--chat-ink-soft)]">typing…</span>
  else if (draft)
    line = (
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0 font-semibold text-[var(--chat-ink)]">Draft</span>
        <span className="truncate">{draft}</span>
      </span>
    )
  else if (c.last)
    line = (
      <span className="flex min-w-0 items-center gap-1">
        {c.last.from === 'me' && c.last.kind !== 'note' ? <span role="img" aria-label={c.typing ? 'Read' : 'Delivered'} className="inline-flex"><TickMark read={c.typing} size="list" className={c.typing ? '' : 'text-[var(--chat-meta)]'} /></span> : null}
        {Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null}
        <span className="truncate">{c.last.text}</span>
      </span>
    )
  else line = <span>{c.isGroup ? 'Group chat' : 'Your assistant'}</span>

  return (
    <li data-id={c.id} className="group relative overflow-hidden bg-[var(--chat-list)]">
      {/* Swipe actions exist only where WhatsApp has them: on an iPhone. */}
      {ios ? side(acts.right, false) : null}
      {ios ? side(acts.left, true) : null}
      <div ref={face} className="chat-row relative touch-pan-y bg-[var(--chat-list)]" {...longPress((_el, at) => (web ? setMenu(true) : (tickAtLift(at.x, at.y, 12), onHold())))}>
        <Link
          onPointerDown={() => prefetch(c.id)}
          {...chatRoute(c.id)}
          onClick={(e) => {
            // A row that is slid open closes on a tap, and opens nothing; while rows are selected a tap selects.
            if (tx.current) (e.preventDefault(), close())
            else if (selecting) (e.preventDefault(), onHold())
            else {
              // At a start drawn from the phone, the chat opens once the server's list is on screen (a moment, at
              // most TAP_WAIT_MS), so the list an iPhone pictures under it is the current one (lib/phonecopy.ts).
              const settling = listSettling()
              if (!settling) return
              e.preventDefault()
              const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
              void Promise.race([settling, new Promise((r) => setTimeout(r, TAP_WAIT_MS))]).then(frame).then(() => navigate(chatRoute(c.id)))
            }
          }}
          aria-selected={selecting ? !!selected : undefined}
          className={cn('flex items-center gap-3 pl-4 pr-0 sm:mx-2 sm:rounded-[12px] sm:pl-2', selected || active ? 'bg-[var(--chat-selected)]' : 'active:bg-[var(--chat-press)] sm:hover:bg-[var(--chat-press)]')}
          draggable={false}
        >
          <span className="relative size-[52px] shrink-0">
          {/* Selected on Android: a tick on the picture, as WhatsApp's, in Impulse's ink. */}
          {selected ? (
            <span className="absolute -bottom-0.5 -right-0.5 z-[1] flex size-[22px] items-center justify-center rounded-full border-2 border-[var(--chat-list)] bg-[var(--chat-ink)] text-[var(--chat-bg)]" aria-hidden>
              <Check className="size-3" strokeWidth={3.5} />
            </span>
          ) : null}
          <span className="block size-full overflow-hidden rounded-full bg-ink">
            {c.isGroup ? (
              <GroupFace picture={c.picture} size="lg" />
            ) : (
              <ImpulseAvatar className="size-full" />
            )}
          </span>
          </span>
          <span className="min-w-0 flex-1 py-3 pr-4 sm:pr-2">
            <span className="flex items-baseline justify-between gap-2">
              <span className={cn('truncate text-[16.5px] text-[var(--chat-ink)]', c.unread ? 'font-semibold' : 'font-medium')}>{c.name}</span>
              {c.last ? <span className={cn('shrink-0 text-[12.5px] tabular-nums', c.unread ? 'font-semibold text-[var(--chat-ink)]' : 'text-[var(--chat-meta)]')}>{when(c.last.at)}</span> : null}
            </span>
            <span className="mt-0.5 flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 text-[15px] leading-snug text-[var(--chat-meta)]">{line}</span>
              <span className="flex shrink-0 items-center gap-1.5 text-[var(--chat-meta)]">
                {c.muted ? <VolumeX className="size-4" aria-label="Muted" /> : null}
                {c.pinned ? <Pin className="size-4 rotate-45" aria-label="Pinned" /> : null}
                {web ? <span className={cn('shrink-0 transition-[width] duration-150', menu ? 'w-5' : 'w-0 group-hover:w-5')} aria-hidden /> : null}
                {c.unread ? <span className={cn('flex h-[21px] min-w-[21px] items-center justify-center rounded-full px-1.5 text-[12px] font-semibold text-[var(--chat-bg)]', c.muted ? 'bg-[var(--color-ink-faint)]' : 'bg-[var(--chat-ink)]')} aria-label={`${c.unread} unread`}>{c.unread}</span> : null}
              </span>
            </span>
          </span>
        </Link>
      </div>
      {web ? (
        // WhatsApp Web's (the owner's recording, 2026-12-05): on hover a plain grey chevron at the end of the message
        // line, which makes room for it; its menu drops from it, rightwards, each item with its icon.
        <MenuRoot open={menu} onOpenChange={setMenu}>
          <MenuTrigger className={cn('absolute bottom-[13px] right-4 flex size-5 items-center justify-center text-[var(--chat-meta)] transition-opacity duration-150 focus-visible:opacity-100', menu ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')} aria-label={`${c.name}, chat options`}>
            <ChevronDown className="size-5" strokeWidth={1.75} aria-hidden />
          </MenuTrigger>
          <MenuContent align="start" className="chat chat-web min-w-[13rem] rounded-[14px] border-0 bg-[var(--chat-surface)] py-2 shadow-[var(--chat-shadow)] ring-1 ring-[var(--chat-line)] [&_[role=menuitem]]:min-h-[36px] [&_[role=menuitem]]:gap-3.5 [&_[role=menuitem]]:rounded-[8px] [&_[role=menuitem]]:px-3 [&_[role=menuitem]]:text-[14.5px] [&_[role=menuitem]]:data-[highlighted]:bg-[var(--chat-press)] [&_svg]:size-[18px] [&_svg]:shrink-0 [&_svg]:text-[var(--chat-ink-soft)]">
            {c.isGroup ? <MenuItem onSelect={() => onAction(c.archived ? 'unarchive' : 'archive')}><Archive aria-hidden />{c.archived ? 'Unarchive chat' : 'Archive chat'}</MenuItem> : null}
            <MenuItem onSelect={() => onAction(c.muted ? 'unmute' : 'mute')}>{c.muted ? <Bell aria-hidden /> : <BellOff aria-hidden />}{c.muted ? 'Unmute notifications' : 'Mute notifications'}</MenuItem>
            <MenuItem onSelect={() => onAction(c.pinned ? 'unpin' : 'pin')}>{c.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}{c.pinned ? 'Unpin chat' : 'Pin chat'}</MenuItem>
            <MenuItem onSelect={() => onAction(c.unread ? 'read' : 'unread')}>{c.unread ? <MailOpen aria-hidden /> : <MailCheck aria-hidden />}{c.unread ? 'Mark as read' : 'Mark as unread'}</MenuItem>
            {c.isGroup && onLeave ? <MenuItem className="text-bad [&_svg]:!text-bad" onSelect={onLeave}><LogOut aria-hidden />Exit group</MenuItem> : null}
          </MenuContent>
        </MenuRoot>
      ) : null}
    </li>
  )
}

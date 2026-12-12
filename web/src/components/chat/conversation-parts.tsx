// Pieces of the open conversation's screen (routes/chat.tsx Conversation), drawn here so the conversation itself
// keeps to its state, scrolling and sending: the name in the header, the jump-down button, the bar for picked
// messages and a computer's search panel. Each draws only what it is given.
import { ChevronDown, Copy, Forward, Search, Star, StarOff, Trash2, X, MessageSquare } from 'lucide-react'
import { dayLabel, presence, timeLabel, type ChatItem } from '@/lib/chat'
import { habits } from '@/lib/habits'
import { hapticTap, tick } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { toast } from '@/components/ui/toast'
import { RichText } from '@/components/chat/bubble'
import { Panel } from '@/components/chat/sheets'
import { GroupFace, ImpulseAvatar, SymbolArrowDownRounded, SymbolDoubleDown } from '@/components/chat/wa-icons'

/**
 * The chat's picture, name and the line under it ("online", "typing…", a group's members), which opens its info.
 * `pill` is an iPhone's: the name in a glass pill over the wallpaper. Otherwise it fills the header's bar.
 */
export function ChatTitle({ pill, title, isGroup, picture, members, busy, onOpen, thread }: { /** A thread of the chat: a speech bubble for its face, and the mark writing while Impulse works, as in Instinct's app. */ thread?: boolean; pill: boolean; title: string; isGroup: boolean; picture?: string; members?: Array<{ id: string; name: string }>; busy: boolean; onOpen: () => void }) {
  const face = isGroup ? <GroupFace picture={picture} size="sm" /> : thread && !busy ? <span className="flex size-full items-center justify-center rounded-full bg-[var(--chat-surface)] ring-1 ring-[var(--chat-line)]"><MessageSquare className="size-[45%] text-[var(--chat-ink)]" aria-hidden /></span> : <ImpulseAvatar className="size-full" working={busy} />
  const under = isGroup ? (busy ? 'Impulse is typing…' : (members?.map((m) => m.name).join(', ') ?? '')) : presence(busy)
  if (pill)
    return (
      <button type="button" onClick={onOpen} className="chat-glass flex h-[44.33px] min-w-0 items-center gap-2.5 rounded-full pl-[2.33px] pr-[17px] text-left">
        <span className={cn('size-[39.33px] shrink-0 overflow-hidden rounded-full', isGroup ? 'bg-ink' : '')}>
          {face}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[16px] font-semibold leading-tight">{title}</span>
          <span className={cn('block truncate text-[12.5px] leading-tight', busy ? 'text-[var(--chat-head-ink)]' : 'text-[var(--chat-meta)]')}>
            {under}
          </span>
        </span>
      </button>
    )
  return (
    <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-0.5 pl-1 text-left">
      <span className={cn('relative size-10 shrink-0 overflow-hidden rounded-full', isGroup ? 'bg-ink' : '')}>
        {face}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[16px] font-semibold leading-tight">{title}<span className="sr-only">, open info</span></span>
        <span className={cn('block truncate text-[13px] leading-tight', busy || habits() === 'android' ? 'text-[var(--chat-head-ink)]' : 'text-[var(--chat-meta)]')}>
          {under}
        </span>
      </span>
    </button>
  )
}

/** The jump-down button, floating `bottom` over the bar under the conversation, with how many arrived since. */
export function JumpButton({ onJump, newCount, landing, docked, bottom }: { onJump: () => void; newCount: number; landing: boolean; docked: boolean; bottom: number }) {
  return (
    // The press does not take focus, so an open keyboard stays open while it scrolls, as Send does (the owner). A
    // tick under the finger as it goes down, on Android and on an iPhone (the owner, 2026-12-05).
    <button ref={hapticTap} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => (tick(20), onJump())} className={cn(
        'absolute z-20 flex items-center justify-center rounded-full after:absolute after:-inset-2',
        // Each as its WhatsApp draws it, measured from the owner's Android screenshots and his WhatsApp Web (2026-12-05):
        // Android's 32 across, nearly white and a little see-through, with a soft shadow and no outline, 12 from the
        // edge and 19 over the field; WhatsApp Web's 44, white (dark #242626) with its own shadow, 15 from the edge
        // and 17 over the field, unchanged under the mouse.
        habits() === 'android'
          ? 'right-3 size-8 bg-[var(--chat-jump)] text-[var(--chat-icon)] shadow-[0_1px_2px_rgb(0_0_0/0.14),0_1px_5px_rgb(0_0_0/0.08)]'
          : habits() === 'web'
            ? cn('right-[15px] size-11 bg-[var(--chat-jump)] text-[var(--chat-jump-ink)] shadow-[0_1px_1px_rgb(10_10_10/0.06),0_2px_5px_rgb(10_10_10/0.2)]', docked ? 'sm:right-[calc(24rem+15px)]' : '')
            : cn('chat-hover-ring right-3 size-10 bg-[var(--chat-float)] text-[var(--chat-ink)] shadow-[var(--chat-shadow)] ring-1 ring-[var(--chat-line)]', docked ? 'sm:right-[25.5rem]' : ''),
        newCount ? 'chat-pulse' : '',
        landing ? 'pointer-events-none opacity-0 transition-opacity duration-150' : '',
      )}
      style={{ bottom: bottom + (habits() === 'android' ? 13 : habits() === 'web' ? 11 : 12) }} aria-label={newCount ? `${newCount} new messages, jump to latest` : 'Jump to latest'}>
      {habits() === 'android' ? <SymbolDoubleDown className="size-[22px]" /> : habits() === 'web' ? <SymbolArrowDownRounded className="size-6" /> : <ChevronDown className="size-5" strokeWidth={2} />}
      {newCount ? <span className="absolute -right-1 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--chat-ink)] px-1 text-[11px] font-semibold text-[var(--chat-bg)]">{newCount}</span> : null}
    </button>
  )
}

/**
 * WhatsApp's bar for picked messages, in place of the field: how many, then Star, Copy, Forward and Delete. `selected`
 * is the ids in the order they were tapped; each action passes them on in the order they were written.
 */
export function MessageSelectionBar({ selected, items, onClear, onStar, onForward, onDelete }: { selected: string[]; items: ChatItem[]; onClear: () => void; onStar: (ids: string[], on: boolean) => void; onForward: (ids: string[]) => void; onDelete: (ids: string[]) => void }) {
  const picked = items.filter((i) => selected.includes(i.id))
  const allStarred = picked.every((i) => i.starred)
  const btn = 'chat-hover-ring flex size-11 items-center justify-center rounded-full text-[var(--chat-ink)]'
  return (
    <div role="toolbar" aria-label={`${selected.length} selected`} className="z-10 flex items-center gap-1 border-t border-[var(--chat-line)] bg-[var(--chat-bg)] px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 sm:px-4">
      <button type="button" onClick={onClear} className="chat-hover-ring flex size-11 items-center justify-center rounded-full" aria-label="Cancel selection">
        <X className="size-5" />
      </button>
      <span className="flex-1 text-[15px] font-medium" aria-live="polite">{selected.length} selected</span>
      <button type="button" onClick={() => onStar(picked.map((i) => i.id), !allStarred)} className={btn} aria-label={allStarred ? 'Unstar' : 'Star'}>
        {allStarred ? <StarOff className="size-5" /> : <Star className="size-5" />}
      </button>
      {/* Copy only when there are words to copy: photos alone would empty the clipboard and still say copied. */}
      <button type="button" disabled={!picked.some((i) => i.text)} onClick={() => void navigator.clipboard?.writeText(picked.map((i) => i.text).filter(Boolean).join('\n\n')).then(() => (toast(picked.length > 1 ? `${picked.length} messages copied` : 'Copied'), onClear()))} className={cn(btn, 'disabled:opacity-30')} aria-label="Copy">
        <Copy className="size-5" />
      </button>
      <button type="button" onClick={() => onForward(picked.map((i) => i.id))} className={btn} aria-label="Forward">
        <Forward className="size-5" />
      </button>
      <button type="button" onClick={() => onDelete(picked.map((i) => i.id))} className={cn(btn, 'text-bad')} aria-label="Delete">
        <Trash2 className="size-5" />
      </button>
    </div>
  )
}

/**
 * On a computer, as WhatsApp Web: the search opens beside the conversation and lists what it finds, newest first; a
 * click goes to the message. `at` is which match is current, counted from the newest.
 */
export function DeskSearch({ find, matches, at, title, isGroup, names, onFind, onPick, onClose }: { find: string; matches: ChatItem[]; at: number; title: string; isGroup: boolean; names: (from: string) => string; onFind: (q: string) => void; onPick: (n: number, id: string) => void; onClose: () => void }) {
  return (
    <Panel title="Search messages" onClose={onClose}>
      <div className="p-3">
        <label className="flex h-10 items-center gap-2 rounded-full bg-[var(--chat-search)] px-3.5 text-[var(--chat-meta)] focus-within:shadow-[0_0_0_3px_var(--chat-ring)]">
          <Search className="size-[18px] shrink-0" aria-hidden />
          <input autoFocus value={find} onChange={(e) => onFind(e.target.value)} placeholder="Search" aria-label="Search the conversation" className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-[var(--chat-ink)] outline-none placeholder:text-[var(--chat-meta)]" />
        </label>
      </div>
      {find.length > 1 ? (
        matches.length ? (
          <ul aria-label={`${matches.length} found`}>
            {[...matches].reverse().map((m, n) => (
              <li key={m.id}>
                <button type="button" onClick={() => onPick(n, m.id)} aria-current={at === n ? 'true' : undefined} className={cn('block w-full border-b border-[var(--chat-line)] px-4 py-2.5 text-left hover:bg-[var(--chat-press)]', at === n ? 'bg-[var(--chat-selected)]' : '')}>
                  <span className="block text-[12px] text-[var(--chat-meta)]">{dayLabel(m.at)}, {timeLabel(m.at)}</span>
                  <span className="line-clamp-2 block text-[14px] leading-snug text-[var(--chat-ink)]">
                    {m.from === 'me' ? 'You: ' : isGroup ? `${names(m.from)}: ` : ''}
                    <RichText text={m.text} find={find} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-6 text-center text-[14px] text-[var(--chat-meta)]">No messages found</p>
        )
      ) : (
        <p className="px-4 py-6 text-center text-[14px] text-[var(--chat-meta)]">Search for messages in {title}</p>
      )}
    </Panel>
  )
}

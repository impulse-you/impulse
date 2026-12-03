// What a chat on the list offers besides its swipes, as WhatsApp lays it out on each phone (the owner's
// screenshots, 2026-12-03, measured at 3x on the iPhone). An iPhone: the More sheet, opened by the More swipe or
// a press and hold, on #f4f4f4 with the chat's picture and name, a close button, and the actions in white cards
// (the ones that cannot be undone in red). Android: the bar that replaces the list's header while rows are
// selected, with the count, pin, mute, archive and a menu for the rest.
import { useBackClose } from '@/lib/back'
import { Bell, BellOff, Info, LogOut, Users, X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ChatRow, RowAction } from '@/components/chat/row'
import { MaterialArchive, MaterialBack, MaterialMore, MaterialPin, ImpulseAvatar, GroupPicture } from '@/components/chat/wa-icons'
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import { cn } from '@/lib/utils'

function Avatar({ c, className }: { c: ChatRow; className?: string }) {
  return (
    <span className={cn('block shrink-0 overflow-hidden rounded-full bg-ink', className)}>
      {c.isGroup && c.picture ? (
        <GroupPicture emoji={c.picture} className="text-2xl" />
      ) : c.isGroup ? (
        <span className="flex size-full items-center justify-center bg-[var(--wa-avatar)] text-[var(--wa-avatar-ink)]">
          <Users className="size-5" aria-hidden />
        </span>
      ) : (
        <ImpulseAvatar className="size-full" />
      )}
    </span>
  )
}

/** The iPhone's More sheet for one chat. */
export function MoreSheet({ c, onClose, onAct, onInfo, onLeave }: { c: ChatRow; onClose: () => void; onAct: (a: RowAction) => void; onInfo: () => void; onLeave: () => void }) {
  useBackClose(true, onClose)
  const row = 'flex h-[49.33px] w-full items-center gap-[19.67px] pl-[19.67px] text-left text-[17px] active:bg-black/5'
  const icon = 'flex w-[21px] shrink-0 justify-center [&>svg]:size-[21px]'
  const line = (label: ReactNode, glyph: ReactNode, onClick: () => void, red?: boolean, first?: boolean) => (
    <button type="button" onClick={onClick} className={cn(row, red ? 'text-[var(--wa-more-red)]' : 'text-[var(--wa-ink)]')}>
      <span className={icon} aria-hidden>
        {glyph}
      </span>
      <span className={cn('flex h-full flex-1 items-center pr-4', first ? '' : 'border-t-[0.33px] border-[var(--wa-line)]')}>{label}</span>
    </button>
  )
  return (
    <div className="fixed inset-0 z-50 flex items-end" role="dialog" aria-modal="true" aria-label={c.name}>
      <div className="absolute inset-0 bg-black/30" style={{ animation: 'wa-fade 200ms ease-out both' }} onClick={onClose} />
      <div className="relative w-full rounded-t-[38px] bg-[var(--wa-more-bg)] px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[13px]" style={{ animation: 'wa-rise 280ms cubic-bezier(0.2, 0.85, 0.25, 1) both' }}>
        <div className="flex h-[44px] items-center gap-[17.67px]">
          <Avatar c={c} className="size-[44px]" />
          <span className="min-w-0 flex-1 truncate text-[17px] font-semibold text-[var(--wa-ink)]">{c.name}</span>
          <button type="button" onClick={onClose} className="flex size-[44px] items-center justify-center rounded-full border-[0.33px] border-black/10 bg-[var(--wa-more-card)] text-[var(--wa-ink)] shadow-[0_1px_2px_rgb(0_0_0/0.06)]" aria-label="Close">
            <X className="size-[20px]" strokeWidth={1.6} />
          </button>
        </div>
        <div className="mt-[13px] overflow-hidden rounded-[22px] bg-[var(--wa-more-card)]">
          {line(c.muted ? 'Unmute' : 'Mute', c.muted ? <Bell strokeWidth={1.6} /> : <BellOff strokeWidth={1.6} />, () => onAct(c.muted ? 'unmute' : 'mute'), false, true)}
          {line(c.isGroup ? 'Group info' : 'Contact info', <Info strokeWidth={1.6} />, onInfo)}
        </div>
        {c.isGroup ? (
          <div className="mt-[11px] overflow-hidden rounded-[22px] bg-[var(--wa-more-card)]">{line('Exit group', <LogOut strokeWidth={1.6} />, onLeave, true, true)}</div>
        ) : null}
      </div>
    </div>
  )
}

/** Android's bar over the list while rows are selected. */
export function SelectionBar({ chats, onClose, onAct, onInfo, onLeave }: { chats: ChatRow[]; onClose: () => void; onAct: (a: RowAction) => void; onInfo: (c: ChatRow) => void; onLeave: (c: ChatRow) => void }) {
  const one = chats.length === 1 ? chats[0] : undefined
  const allPinned = chats.every((c) => c.pinned)
  const allMuted = chats.every((c) => c.muted)
  const groups = chats.length > 0 && chats.every((c) => c.isGroup)
  const anyUnread = chats.some((c) => c.unread > 0)
  const btn = 'flex size-12 items-center justify-center rounded-full text-[var(--wa-ink)] active:bg-[var(--wa-press)]'
  return (
    <div className="-mx-4 flex h-14 items-center bg-[var(--wa-list)] pl-1 pr-1" role="toolbar" aria-label={`${chats.length} selected`}>
      <button type="button" onClick={onClose} className={btn} aria-label="Cancel selection">
        <MaterialBack className="size-6" />
      </button>
      <span className="ml-3 flex-1 text-[22px] text-[var(--wa-ink)]">{chats.length}</span>
      <button type="button" onClick={() => onAct(allPinned ? 'unpin' : 'pin')} className={btn} aria-label={allPinned ? 'Unpin' : 'Pin'}>
        <MaterialPin className={cn('size-6', allPinned ? 'opacity-50' : '')} />
      </button>
      <button type="button" onClick={() => onAct(allMuted ? 'unmute' : 'mute')} className={btn} aria-label={allMuted ? 'Unmute' : 'Mute'}>
        {allMuted ? <Bell className="size-6" strokeWidth={1.8} /> : <BellOff className="size-6" strokeWidth={1.8} />}
      </button>
      {groups ? (
        <button type="button" onClick={() => onAct(chats.every((c) => c.archived) ? 'unarchive' : 'archive')} className={btn} aria-label={chats.every((c) => c.archived) ? 'Unarchive' : 'Archive'}>
          <MaterialArchive className="size-6" />
        </button>
      ) : null}
      <MenuRoot>
        <MenuTrigger className={btn} aria-label="More options">
          <MaterialMore className="size-6" />
        </MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={() => onAct(anyUnread ? 'read' : 'unread')}>{anyUnread ? 'Mark as read' : 'Mark as unread'}</MenuItem>
          {one ? <MenuItem onSelect={() => onInfo(one)}>{one.isGroup ? 'Group info' : 'View contact'}</MenuItem> : null}
          {one?.isGroup ? <MenuItem onSelect={() => onLeave(one)}>Exit group</MenuItem> : null}
        </MenuContent>
      </MenuRoot>
    </div>
  )
}

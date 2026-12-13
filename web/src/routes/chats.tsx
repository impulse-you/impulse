// The list of chats, as WhatsApp's Chats tab: a large title, search, the All / Unread / Groups filters, an
// Archived row when anything is archived, then the chats: Impulse first, pinned ones next, the rest by their
// newest message. On a phone it is its own screen; on a computer it is the left pane beside the open
// conversation, as WhatsApp Web lays them out.
import { useTitle } from '@/lib/page'
import { SymbolAdd } from '@/components/chat/wa-icons'
import { useShortcuts } from '@/lib/shortcuts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArrowLeft, Ellipsis, EllipsisVertical, MessageSquare, MessageSquarePlus, Plus, Search, X } from 'lucide-react'
import { api } from '@/lib/api'
import { WIDE } from '@/lib/width'
import { prefetch, readListCache, writeListCache } from '@/lib/chat-cache'
import { usePinnedPage, useTopColour } from '@/lib/frame'
import { toast } from '@/components/ui/toast'
import { dayLabel, TOPIC_WORDS } from '@/lib/chat'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { attempt } from '@/components/ui/toast'
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import { Conversation } from '@/routes/chat'
import { ChatListRow, exitWords, useChatState, type ChatRow, type RowAction } from '@/components/chat/row'
import { MoreSheet, SelectionBar } from '@/components/chat/row-menus'
import { useBackClose } from '@/lib/back'
import { Sheet } from '@/components/chat/sheet'
import { MiniPlayer } from '@/components/chat/mini-player'
import { StarredPanel } from '@/components/chat/starred'
import { cn } from '@/lib/utils'
import { canChat } from '@/lib/install'
import { SLOW_LIST_MS, useLiveState } from '@/lib/live'
import { habits } from '@/lib/habits'
import { FIND_EVENT, FIND_KEY, OPEN_INFO_KEY } from '@/lib/keys'
import { chatRoute } from '@/lib/chat-route'

export type { ChatRow }

interface Found { id: string; at: string; from: string; text: string; thread: string; chat: string }

export function ChatList({ active, page }: { active?: string; page?: boolean }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const ios = habits() === 'ios'
  // Asked for again when the tab's live stream says a chat changed (the shell's useLiveChats); on a timer only while
  // the stream cannot connect.
  const down = useLiveState() === 'down'
  const list = useQuery({ queryKey: ['chats'], queryFn: () => api<{ chats: ChatRow[] }>('/chats'), refetchInterval: down ? SLOW_LIST_MS : false, initialData: () => readListCache<{ chats: ChatRow[] }>(), initialDataUpdatedAt: 0 })
  useEffect(() => {
    if (list.data) writeListCache(list.data)
  }, [list.data])
  // The chats on the list are fetched ahead, so a tap opens a chat already drawn, as WhatsApp's do.
  const ids = (list.data?.chats ?? []).slice(0, 8).map((c) => c.id).join(',')
  useEffect(() => {
    if (!ids) return
    const t = window.setTimeout(() => ids.split(',').forEach(prefetch), 300)
    return () => window.clearTimeout(t)
  }, [ids])
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [filter, setFilter] = useState<'all' | 'unread' | 'groups' | 'conversations'>('all')
  // The threads Impulse has named, as Instinct lists conversations (issue #374). Asked for when their filter is on.
  const topics = useQuery({ queryKey: ['topics'], queryFn: () => api<{ topics: Array<{ id: string; name: string; count: number; at: string }> }>('/topics'), enabled: filter === 'conversations' })
  const [archived, setArchived] = useState(false)
  const [held, setHeld] = useState<ChatRow>()
  // Android: the rows selected by a press and hold (more by a tap), with their actions in the bar over the list.
  const [picked, setPicked] = useState<string[]>([])
  useBackClose(picked.length > 0, () => setPicked([]))
  const [leaving, setLeaving] = useState<ChatRow>()
  const [starred, setStarred] = useState(false)
  // Back closes what is open over the list before anything else: the archive, starred messages, the new group dialog
  // (issue #242; they used to leave the list). Starred and New group are dialogs, closed by Esc themselves.
  useBackClose(archived, () => setArchived(false))
  // On a computer Esc closes the archive too, as WhatsApp Web's (review of PR #243): last, once nothing else took it. A
  // dialog, a menu or a docked panel open when it was pressed is what it closes, and the chat beside the list marks the
  // Esc it uses (a selection, a reply) as taken.
  useEffect(() => {
    if (!archived || habits() !== 'web') return
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const busy = !!document.querySelector('[role="dialog"], [role="menu"], [role="complementary"]')
      window.setTimeout(() => !busy && !e.defaultPrevented && setArchived(false), 0)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [archived])
  useBackClose(starred, () => setStarred(false))
  useBackClose(creating, () => (setCreating(false), setName('')))
  // WhatsApp Web's shortcut for a new group (lib/shortcuts.ts).
  useShortcuts(habits() === 'web', { 'shift+N': () => setCreating(true), N: () => setCreating(true) })
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const all = list.data?.chats ?? [{ id: 'impulse', name: 'Impulse', isGroup: false, unread: 0, pinned: false, muted: false, archived: false, typing: false }]
  const term = q.trim().toLowerCase()
  const found = useQuery({ queryKey: ['chat-search', term], queryFn: () => api<{ items: Found[] }>(`/chat/search?q=${encodeURIComponent(term)}`), enabled: term.length > 1, staleTime: 30_000 })
  const shown = useMemo(
    () =>
      all.filter((c) => {
        if (term) return c.name.toLowerCase().includes(term)
        if (archived) return c.archived
        if (c.archived) return false
        return filter === 'unread' ? c.unread > 0 : filter === 'groups' ? c.isGroup : filter === 'conversations' ? false : true
      }),
    [all, term, archived, filter],
  )
  const archivedCount = all.filter((c) => c.archived).length

  // A chat that moves up or down the list glides to its new place (first position, last position, play).
  const rows = useRef<HTMLUListElement>(null)
  const tops = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const ul = rows.current
    if (!ul) return
    const now = new Map<string, number>()
    for (const li of ul.children as HTMLCollectionOf<HTMLElement>) {
      const id = li.dataset.id
      if (!id) continue
      const top = li.offsetTop
      now.set(id, top)
      const was = tops.current.get(id)
      if (was !== undefined && was !== top) li.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], { duration: 200, easing: 'ease-out' })
    }
    tops.current = now
  }, [shown.map((c) => c.id).join()]) // eslint-disable-line react-hooks/exhaustive-deps

  const setState = useChatState()
  const act = (c: ChatRow, a: RowAction) => {
    setHeld(undefined)
    if (a === 'leave' || a === 'more') return
    setState(c.id, a)
  }
  const openFound = (f: Found) => {
    try {
      sessionStorage.setItem(FIND_KEY, JSON.stringify({ thread: f.thread, q: q.trim(), id: f.id }))
    } catch {
      /* opens the chat without the search */
    }
    // The chat already open beside the list on a computer goes to it itself (routes/chat.tsx), as from Starred.
    window.dispatchEvent(new CustomEvent(FIND_EVENT, { detail: { thread: f.thread, id: f.id, q: q.trim() } }))
    void navigate(chatRoute(f.thread))
  }
  // Contact or group info: the chat, opened on its info screen.
  const openInfo = (c: ChatRow) => {
    try {
      sessionStorage.setItem(OPEN_INFO_KEY, c.id)
    } catch {
      /* opens the chat without its info */
    }
    void navigate(chatRoute(c.id))
  }
  const round = 'flex size-9 items-center justify-center rounded-full'
  const menu = (
    <MenuRoot>
      <MenuTrigger className={cn(round, ios ? 'bg-[var(--chat-press)] text-[var(--chat-ink)]' : 'text-[var(--chat-ink-soft)] hover:bg-[var(--chat-press)] data-[popup-open]:bg-[var(--chat-press)] sm:size-10')} aria-label="More options">
        {ios ? <Ellipsis className="size-5" /> : <EllipsisVertical className="size-[22px]" />}
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={() => setCreating(true)}>New group</MenuItem>
        <MenuItem onSelect={() => setStarred(true)}>Starred messages</MenuItem>
        <MenuItem onSelect={() => void navigate({ to: '/settings' })}>Settings</MenuItem>
      </MenuContent>
    </MenuRoot>
  )
  // Only the list scrolls, never the page: on an iPhone that keeps iOS's frosted band off its top.
  usePinnedPage(page)
  // As a page of its own (on a phone) the tab says Chats; beside a chat on a computer the chat names it.
  useTitle(page ? 'Chats' : undefined)
  // The status bar takes the list's colour, not the chat's it may have shown last.
  const top = useRef<HTMLDivElement>(null)
  useTopColour(top, '--chat-list', page)
  return (
    // On a phone nothing in the list selects as text: a press held on a row went on, once its menu opened, to the
    // iPhone's own selection of the whole page (the owner's recording, 2026-12-05), as WhatsApp's list never does.
    <div ref={top} data-look={ios ? 'ios' : 'android'} className={cn('chat flex h-full flex-col bg-[var(--chat-list)]', habits() === 'web' ? '' : 'select-none [-webkit-touch-callout:none]')}>
      <div className="px-4 pt-[max(0.5rem,var(--status-clear))]">
        {!ios && picked.length ? (
          <SelectionBar
            chats={all.filter((c) => picked.includes(c.id))}
            onClose={() => setPicked([])}
            onAct={(a) => {
              for (const c of all.filter((x) => picked.includes(x.id))) act(c, a)
              setPicked([])
            }}
            onInfo={(c) => (setPicked([]), openInfo(c))}
            onLeave={(c) => (setPicked([]), setLeaving(c))}
          />
        ) : archived ? (
          <div className="flex h-11 items-center gap-3">
            <button type="button" onClick={() => setArchived(false)} className={cn(round, '-ml-2')} aria-label="Back to chats">
              <ArrowLeft className="size-6" />
            </button>
            <h1 className="text-heading/[inherit] font-semibold text-[var(--chat-ink)]">Archived</h1>
          </div>
        ) : ios ? (
          <>
            <div className="flex h-11 items-center justify-between">
              {menu}
              <button type="button" onClick={() => setCreating(true)} className={cn(round, 'bg-[var(--chat-ink)] text-[var(--chat-bg)] transition-colors hover:bg-[color-mix(in_srgb,var(--chat-ink)_90%,transparent)]')} aria-label="New group">
                <Plus className="size-5" strokeWidth={2.25} />
              </button>
            </div>
            <h1 className="mt-1 font-serif text-title leading-tight text-[var(--chat-ink)]">Chats</h1>
          </>
        ) : (
          <div className="flex h-12 items-center justify-between">
            <h1 className="font-serif text-title/[inherit] text-[var(--chat-ink)]">Chats</h1>
            <div className="flex items-center gap-1 sm:gap-2">
              {menu}
              {/* On a computer the new chat is a round button at the top, where WhatsApp Web has it and its size (40,
                  the "+" 24), with the menu beside it as large and 8 apart, its hover as large as the "+" (the owner,
                  2026-12-05). Android's floats below. */}
              <button type="button" onClick={() => setCreating(true)} className="hidden size-10 items-center justify-center rounded-full bg-[var(--chat-ink)] text-[var(--chat-bg)] transition-colors hover:bg-[color-mix(in_srgb,var(--chat-ink)_90%,transparent)] sm:flex" aria-label="New group">
                <SymbolAdd className="size-6" />
              </button>
            </div>
          </div>
        )}
        {archived ? null : (
          <>
            {/* On a computer, as WhatsApp Web's: nothing about the box changes when it is clicked, and the filters stay
                until something is typed (the owner, 2026-12-05: a ring pushed it out of line and the list jumped up). */}
            <label className={cn('mt-2 flex h-10 items-center gap-2 rounded-full bg-[var(--chat-search)] px-3.5 text-[var(--chat-meta)]', habits() === 'web' ? '' : 'focus-within:ring-3 focus-within:ring-[var(--chat-ring)]')}>
              <Search className="size-[18px] shrink-0" aria-hidden />
              <input value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setSearching(true)} onBlur={() => setSearching(false)} placeholder="Search" aria-label="Search chats and messages" enterKeyHint="search" className="h-full min-w-0 flex-1 bg-transparent text-body/[inherit] text-[var(--chat-ink)] outline-none placeholder:text-[var(--chat-meta)]" />
              {q ? (
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setQ('')} aria-label="Clear search" className="flex size-5 items-center justify-center rounded-full bg-[var(--color-ink-faint)] text-[var(--chat-bg)]">
                  <X className="size-3" strokeWidth={3} />
                </button>
              ) : null}
            </label>
            {term || (searching && habits() !== 'web') ? (
              <div className="h-1.5" aria-hidden />
            ) : (
              <div className="mt-2.5 flex gap-2 pb-1" role="tablist" aria-label="Filter chats">
                {(['all', 'unread', 'groups', 'conversations'] as const).map((f) => (
                  <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={cn('rounded-full px-3.5 py-1.5 text-small/[inherit] font-medium capitalize transition-colors', filter === f ? 'bg-[var(--chat-chip-on)] text-[var(--chat-chip-on-ink)] hover:bg-[color-mix(in_srgb,var(--chat-chip-on)_90%,transparent)]' : 'bg-[var(--chat-chip)] text-[var(--chat-ink-soft)] hover:bg-[color-mix(in_srgb,var(--chat-ink)_8%,var(--chat-chip))] hover:text-[var(--chat-ink)]')}>
                    {f}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      {/* A voice note still playing after its chat was left, as WhatsApp shows it over the list. */}
      <MiniPlayer className="mt-1" />
      <div className={cn('mt-1 flex-1 overflow-y-auto overscroll-contain', habits() === 'web' ? 'chat-web-scroll' : '')}>
        {!term && !archived && archivedCount ? (
          <button type="button" onClick={() => setArchived(true)} className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-[var(--chat-press)] sm:mx-2 sm:w-[calc(100%-1rem)] sm:rounded-card sm:px-2 sm:hover:bg-[var(--chat-press)]">
            <span className="flex w-[52px] justify-center text-[var(--chat-ink-soft)]">
              <Archive className="size-5" aria-hidden />
            </span>
            <span className="flex-1 text-body/[inherit] font-medium text-[var(--chat-ink)]">Archived</span>
            <span className="text-small/[inherit] text-[var(--chat-meta)]">{archivedCount}</span>
          </button>
        ) : null}
        {/* On a computer the rows are 2px apart (Campfire's sidebar), so a hovered row never runs into the open one. */}
        <ul ref={rows} aria-label="Chats" data-ready={list.data ? '' : undefined} className="sm:flex sm:flex-col sm:gap-0.5">
          {shown.map((c) => (
            <ChatListRow
              key={c.id}
              c={c}
              active={active === c.id}
              onAction={(a) => act(c, a)}
              onHold={() => (ios ? setHeld(c) : setPicked((p) => (p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id])))}
              onLeave={() => setLeaving(c)}
              selected={!ios && picked.includes(c.id)}
              selecting={!ios && picked.length > 0}
            />
          ))}
        </ul>
        {filter === 'conversations' && !term && !archived ? (
          (topics.data?.topics ?? []).length ? (
            <ul aria-label={TOPIC_WORDS.conversations} className="sm:flex sm:flex-col sm:gap-0.5">
              {topics.data!.topics.map((t) => (
                <li key={t.id}>
                  <Link to="/chat/topic/$id" params={{ id: t.id }} className="flex items-center gap-3 px-4 py-3.5 active:bg-[var(--chat-press)] sm:mx-2 sm:rounded-card sm:px-2 sm:hover:bg-[var(--chat-press)]">
                    {/* As Instinct's app lists conversations: a speech bubble and the thread's name. */}
                    <MessageSquare className="size-[18px] shrink-0 text-[var(--chat-ink-soft)]" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-body/[inherit] text-[var(--chat-ink)]">{t.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null
        ) : null}
        {filter === 'conversations' && !term && !archived && !topics.isLoading ? (
          <p className="px-4 py-3 text-small/[inherit] text-[var(--chat-meta)] sm:px-4">{TOPIC_WORDS.noneMore}</p>
        ) : null}
        {!shown.length && !term && filter !== 'conversations' ? <p className="px-8 py-10 text-center text-body/[inherit] text-[var(--chat-meta)]">{archived ? 'No archived chats' : filter === 'unread' ? 'No unread chats' : filter === 'groups' ? 'No groups yet. Tap + to start one.' : ''}</p> : null}
        {term.length > 1 ? (
          <div>
            <h2 className="bg-[var(--chat-sheet)] px-4 py-1.5 text-small/[inherit] font-semibold uppercase tracking-wide text-[var(--chat-meta)]">Messages</h2>
            {found.data?.items.length ? (
              found.data.items.map((f) => (
                <button key={f.id} type="button" onClick={() => openFound(f)} className="block w-full border-b border-[var(--chat-line)] px-4 py-2.5 text-left active:bg-[var(--chat-sheet)]">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-body/[inherit] font-medium text-[var(--chat-ink)]">{f.chat}</span>
                    <span className="shrink-0 text-fine/[inherit] text-[var(--chat-meta)]">{dayLabel(f.at)}</span>
                  </span>
                  <span className="line-clamp-2 text-small leading-snug text-[var(--chat-meta)]">
                    {f.from === 'me' ? 'You: ' : ''}
                    <Marked text={f.text} find={term} />
                  </span>
                </button>
              ))
            ) : (
              <p className="px-4 py-6 text-center text-body/[inherit] text-[var(--chat-meta)]">{found.isFetching ? 'Searching…' : 'No messages found'}</p>
            )}
          </div>
        ) : null}
      </div>
      {/* Android's round button for a new chat, where WhatsApp has it. The list wears Impulse's own look, so the new
          chat buttons are in its ink rather than WhatsApp's green (the owner, 2026-12-04); only the conversation takes
          WhatsApp's colours. */}
      {!ios && !archived ? (
        <button type="button" onClick={() => setCreating(true)} className="absolute bottom-[calc(var(--tab-h)+1rem+var(--tab-under))] right-4 flex size-14 items-center justify-center rounded-surface bg-[var(--chat-ink)] text-[var(--chat-bg)] hover:bg-[color-mix(in_srgb,var(--chat-ink)_90%,transparent)] elevation-floating sm:hidden" aria-label="New group">
          <MessageSquarePlus className="size-6" />
        </button>
      ) : null}
      {held ? <MoreSheet c={held} onClose={() => setHeld(undefined)} onAct={(a) => act(held, a)} onInfo={() => (setHeld(undefined), openInfo(held))} onLeave={() => (setHeld(undefined), setLeaving(held))} /> : null}
      {leaving ? (
        // The same question the info screen asks.
        <Sheet title={exitWords(leaving.name, !!leaving.alone).title} onClose={() => setLeaving(undefined)}>
          <p className="px-6 pb-3 text-center text-small/[inherit] text-[var(--chat-meta)]">{exitWords(leaving.name, !!leaving.alone).text}</p>
          <button
            type="button"
            onClick={() => {
              const g = leaving
              setLeaving(undefined)
              void api('/chat/leave', { thread: g.id })
                .then(() => qc.invalidateQueries({ queryKey: ['chats'] }))
                .catch(() => toast('That did not work. Try again.', 'bad'))
            }}
            className="flex w-full items-center justify-center px-5 py-3.5 text-body/[inherit] font-medium text-bad active:bg-[var(--chat-press)]"
          >
            {exitWords(leaving.name, !!leaving.alone).button}
          </button>
          <button type="button" onClick={() => setLeaving(undefined)} className="flex w-full items-center justify-center border-t border-[var(--chat-line)] px-5 py-3.5 text-body/[inherit] active:bg-[var(--chat-press)]">
            Cancel
          </button>
        </Sheet>
      ) : null}
      {starred ? <StarredPanel onClose={() => setStarred(false)} /> : null}
      <Dialog open={creating} onOpenChange={(o) => (setCreating(o), setName(''))}>
        <DialogContent top focusFirst={!window.matchMedia('(pointer: coarse)').matches} title="New group" description="A group chat with friends and Impulse. Impulse reads along and helps with plans, bookings and splitting costs. Anyone you invite needs Impulse on their phone.">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void attempt(async () => {
                const g = await api<{ id: string }>('/chat/groups', { name: name.trim() })
                await qc.invalidateQueries({ queryKey: ['chats'] })
                setCreating(false)
                void navigate({ to: '/chat/$id', params: { id: g.id } })
              })
            }}
            className="space-y-4"
          >
            <Field label="Group name">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoComplete="off" autoFocus={!window.matchMedia('(pointer: coarse)').matches} />
            </Field>
            <Button type="submit" size="lg" className="w-full" disabled={!name.trim()}>
              Create group
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** A line of a found message with what was searched for in bold, around where it appears. */
function Marked({ text, find }: { text: string; find: string }) {
  const at = text.toLowerCase().indexOf(find)
  if (at < 0) return <>{text.slice(0, 140)}</>
  const from = Math.max(0, at - 40)
  return (
    <>
      {from ? '…' : ''}
      {text.slice(from, at)}
      <strong className="font-semibold text-[var(--chat-ink)]">{text.slice(at, at + find.length)}</strong>
      {text.slice(at + find.length, at + find.length + 100)}
    </>
  )
}

/** Chat on a computer: the list on the left, the conversation on the right. On a phone, just the conversation. */
export function ChatFrame({ active, children }: { active: string; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0">
      <aside className="hidden w-[22rem] shrink-0 border-r border-line sm:block lg:w-[26rem]">
        <ChatList active={active} />
      </aside>
      <div className="relative min-w-0 flex-1">{children}</div>
    </div>
  )
}

export function ChatsPage() {
  const navigate = useNavigate()
  // The list alone is a narrow window's screen. A window made wide shows the chat with the list beside it, as opening
  // /chats in a wide window does (main.tsx), in place of this step rather than as a new one (the owner, 2026-12-13:
  // widened, it stayed a full-width list).
  useEffect(() => {
    const wide = matchMedia(WIDE)
    const go = () => void (wide.matches && navigate({ to: '/chat', replace: true }))
    go()
    wide.addEventListener('change', go)
    return () => wide.removeEventListener('change', go)
  }, [navigate])
  return <ChatList page />
}

export function GroupChatPage() {
  const { id } = useParams({ strict: false }) as { id: string }
  return (
    <ChatFrame active={id}>
      <Conversation key={id} thread={id} />
    </ChatFrame>
  )
}

/** One thread of the person's chat with Impulse: the chat's own page, showing only the thread. */
export function TopicChatPage() {
  const { id } = useParams({ strict: false }) as { id: string }
  return (
    <ChatFrame active="impulse">
      <Conversation key={id} thread="impulse" topic={id} />
    </ChatFrame>
  )
}

export function ImpulseChatPage() {
  return (
    <ChatFrame active="impulse">
      <Conversation thread="impulse" />
    </ChatFrame>
  )
}

/** Opening a group's invite link: join, then into the group. */
export function JoinGroupPage() {
  const { code } = useParams({ strict: false }) as { code: string }
  const navigate = useNavigate()
  const join = useQuery({ queryKey: ['join', code], queryFn: () => api<{ id: string; name: string }>('/chat/join', { code }), retry: false, staleTime: Infinity })
  const here = canChat()
  useEffect(() => {
    if (join.data && here) void navigate({ to: '/chat/$id', params: { id: join.data.id }, replace: true })
  }, [join.data, here, navigate])
  return (
    <div className="mx-auto max-w-sm px-5 py-16 text-center">
      {join.data && !here ? (
        <>
          <h1 className="font-serif text-heading">You're in "{join.data.name}"</h1>
          <p className="mt-2 text-ink-soft">The group chat is in the Impulse app. Open Impulse from your Home Screen to see it.</p>
          <p className="mt-4 text-small text-ink-soft">
            No Impulse on your Home Screen yet? <Link to="/settings" className="underline">Add it from Settings</Link>.
          </p>
        </>
      ) : join.isError ? (
        <>
          <h1 className="font-serif text-heading">This invite has expired</h1>
          <p className="mt-2 text-ink-soft">Ask for a new link to the group.</p>
        </>
      ) : (
        <p role="status" className="text-ink-soft">Joining the group…</p>
      )}
    </div>
  )
}

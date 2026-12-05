// Chat (issue #172): the whole conversation with Impulse, from every app, laid out as WhatsApp lays out a
// chat. The header (back to the chat list, Impulse's picture, "online" or "typing…", the call button and the
// menu), the conversation on its wallpaper with a pill for each day, and the composer at the bottom, kept
// above the phone's keyboard.
import { useTitle } from '@/lib/page'
import { startsTyping, useShortcuts } from '@/lib/shortcuts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { handOff, listBeneath, useBackClose } from '@/lib/back'
import { longPress } from '@/lib/gesture'
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronsDown, Copy, Forward, MoreVertical, Phone, Search, Star, StarOff, Trash2, UserPlus, X } from 'lucide-react'
import { useChat, type Pending } from '@/lib/use-chat'
import { dayLabel, merge, newId, placeAll, presence, timeLabel, type ChatFile, type ChatItem } from '@/lib/chat'
import { Bubble, memberSlots, MyFace, RichText, SenderPicture, Tail, type Status } from '@/components/chat/bubble'
import { Composer, type ReplyTo } from '@/components/chat/composer'
import { AboutPanel, CallDetails, DockPanels, MediaPanel, MessageInfo, Panel } from '@/components/chat/sheets'
import { SendMedia } from '@/components/chat/send-media'
import { MiniPlayer } from '@/components/chat/mini-player'
import { setOrder } from '@/lib/voice-player'
import { ForwardPicker } from '@/components/chat/forward'
import { StarredPanel } from '@/components/chat/starred'
import { Sheet } from '@/components/chat/sheet'
import { LocationPicker, LocationView, type Place } from '@/components/chat/location'
import { prepareImage, prepareVideo, type Prepared } from '@/lib/image'
import { MessageMenu, type MenuTarget } from '@/components/chat/menu'
import { useBottomAnchor, useVisibleFrame, useFloatingDates, useTopColour } from '@/lib/frame'
import { useSwipeToReply } from '@/lib/swipe'
import { ReactionsSheet } from '@/components/chat/reactions'
import { WhenSheet, type WhenTap } from '@/components/chat/when-sheet'
import { hapticTap, tick, tickAtLift } from '@/lib/haptics'
import { playSound, readySounds } from '@/lib/sounds'
import { traceKeyboard } from '@/lib/trace'
import { useMe } from '@/components/shell'
import { Viewer, type Shown } from '@/components/chat/viewer'
import { CallSheet } from '@/components/call-sheet'
import { PushAsk } from '@/components/chat/push-card'
import { habits } from '@/lib/habits'
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import { toast } from '@/components/ui/toast'
import { ImpulseAvatar, GroupFace, SymbolArrowDownRounded, SymbolDoubleDown } from '@/components/chat/wa-icons'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import type { Recording } from '@/components/chat/voice'

/** Sends a file's bytes; answers the stored key. Progress is reported as it goes. */
export function upload(file: Blob, name: string, onProgress?: (loaded: number) => void, signal?: AbortSignal): Promise<{ key: string; url: string }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('POST', '/api/chat/upload')
    x.withCredentials = true
    x.setRequestHeader('content-type', file.type || 'application/octet-stream')
    x.setRequestHeader('x-file-name', encodeURIComponent(name))
    x.upload.onprogress = (e) => onProgress?.(e.loaded)
    signal?.addEventListener('abort', () => x.abort())
    x.onabort = () => reject(new DOMException('Stopped', 'AbortError'))
    x.onload = () => {
      const data = (() => {
        try {
          return JSON.parse(x.responseText) as { key?: string; url?: string; error?: string }
        } catch {
          return {}
        }
      })()
      if (x.status >= 200 && x.status < 300 && data.key) resolve({ key: data.key, url: data.url ?? '' })
      else reject(new Error(data.error ?? "That file didn't go through."))
    }
    x.onerror = () => reject(new Error("That file didn't go through. Check your connection."))
    x.send(file)
  })
}

const READ_KEY = (t: string) => `impulse:chat-read:${t}`

export function Conversation({ thread }: { thread: string }) {
  const chat = useChat(thread)
  const navigate = useNavigate()
  const frame = useRef<HTMLDivElement>(null)
  // On a phone the chat is pinned to what is visible above the keyboard (lib/frame.ts).
  const keyboard = useVisibleFrame(frame)
  // The status bar takes the colour at the top of the chat: its wallpaper's.
  useTopColour(frame, habits() === 'ios' ? '--chat-wall' : habits() === 'android' ? '--chat-head' : '--chat-bg')
  const composer = useRef<{ focus(): void; emoji(): void }>(null)
  const qc = useQueryClient()
  const router = useRouter()
  const readSent = useRef<string | undefined>(undefined)
  // Back to the list: over the entry under this chat when there is one (so the phone's own Back matches), else to it.
  const goBack = () => (listBeneath() ? router.history.back() : void navigate({ to: '/chats', replace: true, viewTransition: { types: ['chat-out'] } }))
  useEffect(() => readySounds(), [])
  // The owner's own phone reports how its keyboard moves, so its handling can be tuned from real numbers (lib/trace.ts).
  const admin = !!useMe().data?.admin
  useEffect(() => (admin ? traceKeyboard() : undefined), [admin])
  const ios = habits() === 'ios'
  // The keyboard is open when the visible height falls well short of the screen: the composer then sits right
  // on it, without the room kept for the home indicator.
  const scroller = useRef<HTMLDivElement>(null)
  useBottomAnchor(scroller)
  useFloatingDates(scroller)
  // Messages that arrive while the chat is open slide in, as WhatsApp's do; what was there on opening does not, nor
  // what the server adds to the saved copy in the first moments (it is catching up, not arriving). A sliding message
  // counts toward the chat's height in Safari, so one sliding as the chat opened left the newest messages a little
  // high until it settled, and then they dropped (the owner's recording, 2026-12-04).
  const born = useRef<Set<string> | undefined>(undefined)
  const tail = useRef<Set<string>>(new Set())
  const opened = useRef(performance.now())
  // Opening another chat in the same screen (a computer's list beside the chat) starts the moment again.
  const openedFor = useRef(thread)
  if (openedFor.current !== thread) (openedFor.current = thread), (opened.current = performance.now())
  const settled = () => performance.now() - opened.current > 1200
  const fresh = (i: ChatItem) => !!born.current && !born.current.has(i.cid ?? i.id) && tail.current.has(i.cid ?? i.id) && settled()
  // Whether the typing bubble eases in is decided once, as it appears: decided on every draw, a bubble already there
  // when the chat opened started its rise on the next draw (opening "+", say), which moved the chat 16 up in Safari.
  const typingRises = useRef<boolean | undefined>(undefined)
  if (!chat.busy) typingRises.current = undefined
  else typingRises.current ??= settled()
  // A reply being written is kept with the draft, so leaving the chat and coming back does not lose it.
  const REPLY_KEY = `impulse:chat-reply:${thread}`
  const [reply, setReplyState] = useState<ReplyTo | undefined>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(`impulse:chat-reply:${thread}`) ?? 'null') ?? undefined
    } catch {
      return undefined
    }
  })
  const setReply = (r: ReplyTo | undefined) => {
    setReplyState(r)
    try {
      if (r) sessionStorage.setItem(REPLY_KEY, JSON.stringify(r))
      else sessionStorage.removeItem(REPLY_KEY)
    } catch {
      /* kept for this visit only */
    }
  }
  const [action, setAction] = useState<MenuTarget>()
  // The message whose reactions are being looked at (components/chat/reactions.tsx).
  const [reactionsOf, setReactionsOf] = useState<string>()
  // A date or time tapped in a message (chat/when-sheet.tsx).
  const [whenTap, setWhenTap] = useState<WhenTap>()
  useEffect(() => {
    const on = (e: Event) => setWhenTap((e as CustomEvent<WhenTap>).detail)
    window.addEventListener('chat-when', on)
    return () => window.removeEventListener('chat-when', on)
  }, [])
  const [viewer, setViewer] = useState<{ all: Shown[]; start: number }>()
  const [picked, setPicked] = useState<{ files: File[]; document?: boolean }>()
  // Sends that are still going up, so their ring's cross can stop them.
  const going = useRef(new Map<string, AbortController>())
  const [panel, setPanel] = useState<{ kind: 'call' | 'info' | 'media' | 'about' | 'starred'; item?: ChatItem }>()
  // Opened from the list's "Contact info" or "Group info": straight to the info screen.
  useEffect(() => {
    try {
      if (sessionStorage.getItem('impulse:open-info') !== thread) return
      sessionStorage.removeItem('impulse:open-info')
      setPanel({ kind: 'about' })
    } catch {
      /* stays on the chat */
    }
  }, [thread])
  const [calling, setCalling] = useState(false)
  const [dropping, setDropping] = useState(false)
  // Forward, Star and Delete, from the press-and-hold menu and from the viewer's bar.
  const [forwarding, setForwarding] = useState<string[]>()
  const [deleting, setDeleting] = useState<string[]>()
  // Several messages picked at once (WhatsApp's Select): their ids, in the order they were tapped (the bar below
  // passes them on in the order they were written).
  const [selecting, setSelecting] = useState<string[]>()
  const toggle = (id: string) => setSelecting((s) => {
    if (!s) return s
    const next = s.includes(id) ? s.filter((x) => x !== id) : [...s, id]
    return next.length ? next : undefined
  })
  const star = (id: string, on: boolean) => {
    chat.patch(id, { starred: on })
    void api('/chat/star', { id, on })
      .then(() => qc.invalidateQueries({ queryKey: ['starred'] }))
      .catch(() => (chat.patch(id, { starred: !on }), toast('That did not save. Try again.', 'bad')))
  }
  const deleteNow = (ids: string[]) => {
    setDeleting(undefined)
    setViewer(undefined)
    setSelecting(undefined)
    // The server takes 100 a time, so a larger selection goes in batches. Each batch leaves the screen as soon as the
    // server has deleted it, so a batch that fails leaves only its own messages showing, and says so.
    const batches = Array.from({ length: Math.ceil(ids.length / 100) }, (_, n) => ids.slice(n * 100, n * 100 + 100))
    void Promise.allSettled(batches.map((b) => api('/chat/delete', { ids: b }).then(() => chat.remove(b)))).then((done) => {
      void qc.invalidateQueries({ queryKey: ['chats'] })
      void qc.invalidateQueries({ queryKey: ['starred'] })
      const gone = done.reduce((n, r, i) => n + (r.status === 'fulfilled' ? batches[i]!.length : 0), 0)
      if (gone === ids.length) return
      toast(gone ? `${gone} of ${ids.length} deleted. Try again for the rest.` : 'That did not delete. Try again.', 'bad')
    })
  }
  // The phone's Back closes whatever is open over the chat before it leaves the chat.
  useBackClose(!!action, () => setAction(undefined))
  useBackClose(!!viewer, () => setViewer(undefined))
  useBackClose(!!picked, () => setPicked(undefined))
  useBackClose(!!panel, () => setPanel(undefined))
  useBackClose(!!selecting, () => setSelecting(undefined))
  const [find, setFind] = useState<string>()
  const [findAt, setFindAt] = useState(0)
  // On a computer a panel docks on the right and the conversation narrows beside it (sheets.tsx DockPanels).
  const docked = habits() === 'web' && (!!panel || find !== undefined)
  // Back closes the search before leaving the chat (issue #242: it used to leave it).
  useBackClose(find !== undefined, () => (setFind(undefined), setFindAt(0)))
  // A computer's keyboard, as WhatsApp Web's (lib/shortcuts.ts): its shortcuts for this chat, Esc to drop the reply
  // or close the search, and a letter typed anywhere starts a message.
  const desk = habits() === 'web'
  const setChatState = (patch: Record<string, boolean>, said: string) =>
    void api('/chat/state', { ...(thread === 'impulse' ? {} : { thread }), ...patch })
      .then(() => (toast(said), qc.invalidateQueries({ queryKey: ['chats'] })))
      .catch(() => toast('That did not work. Try again.', 'bad'))
  const rowOf = () => qc.getQueryData<{ chats: Array<{ id: string; muted: boolean; pinned: boolean; archived: boolean }> }>(['chats'])?.chats.find((c) => c.id === thread)
  useShortcuts(desk, {
    'shift+U': () => setChatState({ unread: true }, 'Marked as unread'),
    'shift+M': () => (rowOf()?.muted ? setChatState({ mute: false }, 'Notifications on') : setChatState({ mute: true }, 'Muted')),
    'shift+P': () => (rowOf()?.pinned ? setChatState({ pin: false }, 'Unpinned') : setChatState({ pin: true }, 'Pinned')),
    'shift+E': () => (thread === 'impulse' ? undefined : rowOf()?.archived ? setChatState({ archive: false }, 'Unarchived') : setChatState({ archive: true }, 'Archived')),
    // Search takes the place of a panel docked on the right (only one docks at a time), as Search in Contact info does.
    'shift+F': () => (setPanel(undefined), setFind('')),
    E: () => composer.current?.emoji(),
  })
  const [flash, setFlash] = useState<string>()
  const [newCount, setNewCount] = useState(0)
  const [atBottom, setAtBottom] = useState(true)
  // The jump-down button fading out while an iPhone's jump lands (below).
  const [landing, setLanding] = useState(false)
  // The height of what is under the conversation, which grows with a reply, a link card, picked files or more lines.
  const [barHeight, setBarHeight] = useState(64)
  const bottomBar = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const o = new ResizeObserver(() => setBarHeight(el.offsetHeight))
    o.observe(el)
    setBarHeight(el.offsetHeight)
    return () => o.disconnect()
  }, [])
  const [readMark] = useState(() => {
    try {
      return localStorage.getItem(READ_KEY(thread)) ?? ''
    } catch {
      return ''
    }
  })
  const isGroup = thread !== 'impulse'
  const title = chat.info?.title ?? (isGroup ? 'Group' : 'Impulse')
  // The tab says which chat this is (and the unread count before it on a computer).
  useTitle(isGroup ? title : 'Chat')
  const names = useCallback(
    (from: string) => (from === 'me' ? 'You' : from === 'impulse' ? 'Impulse' : (chat.info?.members?.find((m) => m.id === from)?.name ?? 'Someone')),
    [chat.info],
  )
  // Each member's colour, by the order they joined, so no two share one.
  const slot = useMemo(() => memberSlots(chat.info?.members?.map((m) => m.id) ?? []), [chat.info])

  // Messages written here and not stored yet, drawn like the rest.
  const shownPending: ChatItem[] = chat.pending.map((p: Pending) => ({ id: `p:${p.cid}`, cid: p.cid, at: p.at, from: 'me', channel: 'app', kind: p.kind, text: p.text, ...(p.files ? { files: p.files } : {}), ...(p.audio ? { audio: p.audio } : {}), ...(p.location ? { location: p.location } : {}), ...(p.replyTo ? { reply: p.replyTo } : {}), ...(p.preview ? { preview: p.preview } : {}) }))
  // A card that was shown while typing stays on the message once it is stored, until the stored one's own card (the same, made once) arrives.
  const typedCards = useRef(new Map<string, NonNullable<ChatItem['preview']>>())
  const all = useMemo(() => merge(chat.items.map((i) => (i.preview === undefined && i.cid && typedCards.current.has(i.cid) ? { ...i, preview: typedCards.current.get(i.cid)! } : i)), shownPending), [chat.items, chat.pending]) // eslint-disable-line react-hooks/exhaustive-deps
  // Only the newest few can be arrivals; an older page loaded on scrolling up is not.
  tail.current = new Set(all.slice(-6).map((i) => i.cid ?? i.id))
  // At most the newest 300 messages are drawn while the person sits at the newest, so a long session stays light
  // (Campfire keeps 300 in its page, 37signals, MIT; models/message_paginator.js). Scrolling up, or going to an
  // older message, draws them all again, keeping the place on screen.
  const CAP = 300
  // Going to an older message draws them all until the person comes back down to the newest themselves: putting the
  // place back after the redraw reads as "at the bottom", which would cap the list again before the jump arrives.
  const firstUnread = useMemo(() => (readMark ? all.find((i) => i.from !== 'me' && i.at > readMark && i.kind !== 'note') : undefined), [readMark, all])
  const uncapped = useRef(0)
  // Never fewer than every message since the "new messages" line (and the one before it), so the line is drawn and
  // the chat opens on it however many arrived while the person was away.
  const unreadAt = firstUnread ? all.indexOf(firstUnread) : -1
  const drawn = Math.max(CAP, unreadAt >= 0 ? all.length - unreadAt + 1 : 0)
  const capped = atBottom && !uncapped.current && all.length > drawn + 20
  const shown = useMemo(() => (capped ? all.slice(-drawn) : all), [all, capped, drawn])
  const days = useMemo(() => placeAll(shown), [shown])
  // The order of this chat's messages for the one voice player, so the note after a note plays next, even once
  // the chat is closed (lib/voice-player.ts).
  useEffect(() => {
    setOrder(
      thread,
      all.filter((i) => i.kind !== 'note').map((i) => (i.kind === 'voice' && i.audio && !i.id.startsWith('p:') ? { id: i.id, thread, src: i.audio.url, from: names(i.from), ...(i.audio.seconds ? { seconds: i.audio.seconds } : {}) } : undefined)),
    )
  }, [all, thread, names])
  // The card under a link is made once on the server, the first time its message is shown; the next poll brings it.
  const askedPreview = useRef(new Set<string>())
  useEffect(() => {
    for (const i of chat.items.slice(-30)) {
      if (!i.link || i.preview !== undefined || askedPreview.current.has(i.id)) continue
      askedPreview.current.add(i.id)
      void api('/chat/preview', { id: i.id }).catch(() => {})
    }
  }, [chat.items])
  const lastImpulse = useMemo(() => [...chat.items].reverse().find((i) => i.from !== 'me' && i.kind !== 'call' && i.kind !== 'note')?.at ?? '', [chat.items])
  const statusOf = (i: ChatItem): Status | undefined => {
    if (i.from !== 'me') return undefined
    const p = chat.pending.find((x) => x.cid === i.cid && i.id.startsWith('p:'))
    if (p) return p.failed ? 'failed' : 'sending'
    return i.at < lastImpulse || chat.busy ? 'read' : 'sent'
  }
  const unreadCount = firstUnread ? all.filter((i) => i.from !== 'me' && i.at >= firstUnread.at).length : 0
  const matches = useMemo(() => (find && find.length > 1 ? all.filter((i) => i.text.toLowerCase().includes(find.toLowerCase())) : []), [find, all])

  // Stay at the newest message unless the person has scrolled up; then count what arrived.
  const lastId = all.at(-1)?.id
  const count = all.length
  const prevCount = useRef(0)
  const firstDraw = useRef(true)
  useLayoutEffect(() => {
    const s = scroller.current
    if (!s || !chat.loaded) return
    if (firstDraw.current) {
      firstDraw.current = false
      const target = firstUnread ? document.getElementById(`unread-${thread}`) : undefined
      if (target) target.scrollIntoView({ block: 'center' })
      else s.scrollTop = s.scrollHeight
    // At the newest, the newest stays in full view. A message caught up in the first moments after opening goes there
    // at once rather than gliding, so the last message is whole from the start (the owner, 2026-12-04).
    // Not while it travels to an older message (`data-going`): pulled down a moment after, it never got there (the
    // owner's iPhone, opening a starred message).
    } else if ((atBottom && !s.hasAttribute('data-going')) || all.at(-1)?.id.startsWith('p:')) s.scrollTo({ top: s.scrollHeight, behavior: count > prevCount.current && settled() ? 'smooth' : 'auto' })
    else if (count > prevCount.current) setNewCount((n) => n + (count - prevCount.current))
    prevCount.current = count
  }, [lastId, chat.loaded, chat.busy]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!chat.loaded) return
    const first = !born.current
    const seen = (born.current ??= new Set())
    // WhatsApp's two small sounds in an open chat: one as a message of yours leaves, one as another arrives.
    if (!first && settled()) {
      const news = all.slice(-6).filter((i) => !seen.has(i.cid ?? i.id) && i.kind !== 'note' && i.kind !== 'call')
      if (news.some((i) => i.from === 'me' && i.id.startsWith('p:'))) playSound('sent')
      else if (news.some((i) => i.from !== 'me')) playSound('received')
    }
    // Given a moment to play before they count as old.
    const t = window.setTimeout(() => all.forEach((i) => seen.add(i.cid ?? i.id)), born.current.size ? 400 : 0)
    return () => window.clearTimeout(t)
  }, [all, chat.loaded])
  // Older pages load on reaching the top, without moving what is on screen.
  const keep = useRef<{ h: number; top: number } | undefined>(undefined)
  const firstId = shown[0]?.id
  useLayoutEffect(() => {
    const s = scroller.current
    if (s && keep.current) {
      // An iPhone still flicking upward would carry on from where it was and jump past the older messages: its
      // momentum is stopped for a frame first, as Campfire does (37signals, MIT; helpers/dom_helpers.js).
      s.style.overflow = 'hidden'
      s.scrollTop = s.scrollHeight - keep.current.h + keep.current.top
      requestAnimationFrame(() => (s.style.overflow = ''))
      keep.current = undefined
    }
  }, [firstId])
  const onScroll = () => {
    const s = scroller.current
    if (!s) return
    const bottom = s.scrollHeight - s.scrollTop - s.clientHeight < 80
    // Leaving the newest with only the newest 300 drawn: the rest come back above without moving what is seen.
    if (!bottom && capped) keep.current = { h: s.scrollHeight, top: s.scrollTop }
    if (bottom && uncapped.current && Date.now() - uncapped.current > 1500) uncapped.current = 0
    setAtBottom(bottom)
    if (bottom) setNewCount(0)
    if (s.scrollTop < 300 && chat.more) {
      keep.current = { h: s.scrollHeight, top: s.scrollTop }
      void chat.loadOlder()
    }
  }
  // What has been seen is remembered, for the "unread messages" line next time.
  useEffect(() => {
    if (!atBottom || !all.length || document.visibilityState !== 'visible') return
    try {
      localStorage.setItem(READ_KEY(thread), all.at(-1)!.at)
    } catch {
      /* nothing to keep it in */
    }
    // Read up to here, for everyone to agree on: the chat list's count and the number on the app's icon.
    const newest = all.at(-1)!.id
    if (readSent.current !== newest && !newest.startsWith('p:')) {
      readSent.current = newest
      void api('/chat/read', thread === 'impulse' ? {} : { thread })
        .then(() => qc.invalidateQueries({ queryKey: ['chats'] }))
        .catch(() => (readSent.current = undefined))
      ;(navigator as Navigator & { clearAppBadge?: () => Promise<void> }).clearAppBadge?.().catch(() => {})
      // Android's dot on the icon is its notifications, not a number the page can clear: the chat's notifications
      // are taken away once it is read, as WhatsApp's are (an iPhone's number goes with clearAppBadge above).
      void navigator.serviceWorker?.getRegistration().then(async (reg) => {
        const here = thread === 'impulse' ? '/chat' : `/chat/${thread}`
        for (const n of (await reg?.getNotifications()) ?? []) if ((n.data as { url?: string } | null)?.url === here) n.close()
      }).catch(() => {})
    }
  }, [atBottom, all, thread]) // eslint-disable-line react-hooks/exhaustive-deps
  // Opened from a search result or a starred message: go to that message, with the search open on what was typed.
  const sought = useRef(false)
  useEffect(() => {
    if (!chat.loaded || sought.current) return
    sought.current = true
    try {
      const f = JSON.parse(sessionStorage.getItem('impulse:find') ?? 'null') as { thread?: string; q?: string; id?: string } | null
      if (!f || f.thread !== thread) return
      sessionStorage.removeItem('impulse:find')
      if (f.q) setFind(f.q)
      if (f.id) window.setTimeout(() => goTo(f.id!), 350)
    } catch {
      /* nothing to go to */
    }
  }, [chat.loaded]) // eslint-disable-line react-hooks/exhaustive-deps

  const jump = (id: string) => {
    const el = document.getElementById(`m-${id}`)
    // An older message not drawn while the newest 300 were: draw them all, then go to it.
    if (!el && capped && all.some((i) => i.id === id)) {
      const s = scroller.current
      if (s) keep.current = { h: s.scrollHeight, top: s.scrollTop }
      uncapped.current = Date.now()
      setAtBottom(false)
      return void requestAnimationFrame(() => requestAnimationFrame(() => jump(id)))
    }
    if (!el) return toast('That message is further back. Scroll up to load it.')
    // The bottom anchor stands aside while it travels (lib/frame.ts).
    const s = scroller.current
    s?.setAttribute('data-going', '')
    window.setTimeout(() => s?.removeAttribute('data-going'), 1500)
    // Away from the newest at once, not only on the scroll event a frame later.
    setAtBottom(false)
    // A message a few screens away glides there; one far back is gone to at once, as WhatsApp does, and its flash
    // shows where it is. (A long glide straight after drawing the older messages also stalls in WebKit.)
    const far = s ? Math.abs(el.getBoundingClientRect().top - s.getBoundingClientRect().top) > s.clientHeight * 3 : false
    el.scrollIntoView({ block: 'center', behavior: far ? 'auto' : 'smooth' })
    setFlash(id)
    setTimeout(() => setFlash(undefined), 1300)
  }
  useEffect(() => {
    const m = matches[matches.length - 1 - findAt]
    if (m) jump(m.id)
  }, [findAt, matches.length]) // eslint-disable-line react-hooks/exhaustive-deps
  // Going to a message as soon as the chat has it, with the chat as it is then: called once on opening, the jump saw the
  // chat as it was at first, before the message was drawn, and stayed at the end (the owner's iPhone, from Starred).
  const jumpRef = useRef(jump)
  jumpRef.current = jump
  const itemsNow = useRef(all)
  itemsNow.current = all
  const goTo = (id: string, n = 0) => {
    if (document.getElementById(`m-${id}`) || itemsNow.current.some((i) => i.id === id)) return jumpRef.current(id)
    if (n < 30) window.setTimeout(() => goTo(id, n + 1), 100)
    // Older than what the chat has loaded: said, as a jump to one does, rather than nothing happening.
    else toast('That message is further back. Scroll up to load it.')
  }
  // A message picked in Starred in this very chat: no new chat opens to look for it, so this one goes to it (the owner,
  // 2026-12-05: on a computer only another chat went to it).
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ thread: string; id: string }>).detail
      if (d?.thread !== thread) return
      try {
        sessionStorage.removeItem('impulse:find')
      } catch {
        /* nothing kept */
      }
      window.setTimeout(() => goTo(d.id), 150)
    }
    window.addEventListener('impulse:find', on)
    return () => window.removeEventListener('impulse:find', on)
  }, [thread]) // eslint-disable-line react-hooks/exhaustive-deps

  // The jump-down button: to the "unread messages" line first when it is still below the middle of the screen
  // (so nothing unread is skipped), then to the newest message (Signal's rule).
  // WhatsApp on Android and WhatsApp Web jump there at once, with no scroll through everything between (the owner,
  // 2026-12-05). WhatsApp on an iPhone, from more than a screen up, empties the wall for a moment (its arrow fading),
  // then slides the newest messages up from a screen below into place, easing out (the owner's recording, measured
  // frame by frame: 170 ms empty, 85 ms of slide); nearer, it glides there.
  const toBottom = () => {
    const s = scroller.current
    if (!s) return
    const ios = habits() === 'ios'
    const behavior: ScrollBehavior = ios ? 'smooth' : 'instant'
    const line = firstUnread ? document.getElementById(`unread-${thread}`) : null
    if (line) {
      const box = s.getBoundingClientRect()
      const at = line.getBoundingClientRect().top - box.top
      if (at > box.height / 2) return void s.scrollTo({ top: s.scrollTop + at - 48, behavior })
    }
    const far = s.scrollHeight - s.clientHeight - s.scrollTop > s.clientHeight
    if (ios && far && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLanding(true)
      s.classList.add('chat-landing')
      s.scrollTo({ top: s.scrollHeight, behavior: 'instant' })
      window.setTimeout(() => {
        s.style.setProperty('--land', `${s.clientHeight}px`)
        s.classList.replace('chat-landing', 'chat-landed')
        setLanding(false)
        window.setTimeout(() => s.classList.remove('chat-landed'), 120)
      }, 170)
    } else s.scrollTo({ top: s.scrollHeight, behavior })
    setNewCount(0)
  }

  const replyBody = reply ? { replyTo: reply.id } : {}
  const sendText = (text: string, card?: { preview?: NonNullable<ChatItem['preview']>; off?: boolean }) => {
    const cid = newId()
    if (card?.preview) typedCards.current.set(cid, card.preview)
    chat.send({ cid, kind: 'text', text, ...(reply ? { replyTo: reply } : {}), ...(card?.preview ? { preview: card.preview } : {}), body: { text, ...replyBody, ...(card?.off ? { noCard: true } : {}) } })
    setReply(undefined)
    setAtBottom(true)
  }

  /**
   * Photos, videos and documents: each is made ready (a picture made smaller, with its size and a tiny preview),
   * shown at once in the conversation with a ring that fills as it goes up, and the message is sent once all
   * are stored. The ring's cross stops it; a failure can be tried again from the start.
   */
  const sendFiles = async (caption: string, files: File[], asDocument = false, quote = reply) => {
    setPicked(undefined)
    setReply(undefined)
    const cid = newId()
    const replyBody = quote ? { replyTo: quote.id } : {}
    const ready: Prepared[] = await Promise.all(files.map((f) => (asDocument ? Promise.resolve({ blob: f as Blob, mime: f.type || 'application/octet-stream', name: f.name }) : /^image\//.test(f.type) ? prepareImage(f) : /^video\//.test(f.type) ? prepareVideo(f) : Promise.resolve({ blob: f as Blob, mime: f.type || 'application/octet-stream', name: f.name }))))
    const describe = (x: Prepared, n: number) => ({ mime: x.mime, name: files[n]!.name, size: x.blob.size, ...(x.w && x.h ? { w: x.w, h: x.h } : {}), ...(x.thumb ? { thumb: x.thumb } : {}), ...(x.seconds !== undefined ? { seconds: x.seconds } : {}), ...(asDocument ? { doc: true } : {}) })
    const local: ChatFile[] = ready.map((x, n) => ({ url: URL.createObjectURL(x.blob), ...describe(x, n), ...(x.poster ? { poster: URL.createObjectURL(x.poster) } : {}) }))
    const p: Pending = { cid, at: new Date().toISOString(), text: caption, kind: 'text', files: local, progress: 0, ...(quote ? { replyTo: quote } : {}), body: {}, again: () => (chat.drop(cid), void sendFiles(caption, files, asDocument, quote)) }
    chat.hold(p)
    setAtBottom(true)
    const stop = new AbortController()
    going.current.set(cid, stop)
    const total = ready.reduce((n, x) => n + x.blob.size, 0) || 1
    const done = ready.map(() => 0)
    let shown = 0
    try {
      const keys = await Promise.all(
        ready.map(async (x, n) => ({
          ...(await upload(x.blob, x.name, (loaded) => {
            done[n] = loaded
            const now = Math.min(0.99, done.reduce((a, b) => a + b, 0) / total)
            // The ring moves in steps worth drawing, not on every packet.
            if (now - shown >= 0.02) chat.hold({ ...p, progress: (shown = now) })
          }, stop.signal)),
          ...describe(x, n),
          // A video's first frame goes up beside it (small; not counted in the ring).
          ...(x.poster ? { poster: (await upload(x.poster, 'poster.jpg', undefined, stop.signal).catch(() => undefined))?.key } : {}),
        })),
      )
      going.current.delete(cid)
      const body = { id: cid, text: caption, files: keys.map(({ url: _u, ...k }) => k), ...replyBody }
      await chat.deliver({ ...p, progress: 1, body })
    } catch (e) {
      going.current.delete(cid)
      if (e instanceof DOMException && e.name === 'AbortError') return
      chat.hold({ ...p, failed: true, body: {} })
      toast(e instanceof Error ? e.message : "That didn't go through.", 'bad')
    }
  }

  const sendVoice = async (r: Recording, quote = reply) => {
    const cid = newId()
    const replyBody = quote ? { replyTo: quote.id } : {}
    const url = URL.createObjectURL(r.blob)
    const p: Pending = { cid, at: new Date().toISOString(), text: '', kind: 'voice', audio: { url, mime: r.mime, seconds: Math.round(r.seconds), ...(r.waveform ? { waveform: r.waveform } : {}) }, ...(quote ? { replyTo: quote } : {}), body: {}, again: () => (chat.drop(cid), void sendVoice(r, quote)) }
    chat.hold(p)
    setReply(undefined)
    setAtBottom(true)
    try {
      const ext = r.mime.includes('mp4') ? 'm4a' : r.mime.includes('ogg') ? 'ogg' : 'webm'
      const up = await upload(r.blob, `voice-note.${ext}`)
      await chat.deliver({ ...p, body: { id: cid, voice: { key: up.key, mime: r.mime, seconds: Math.round(r.seconds), ...(r.waveform ? { waveform: r.waveform } : {}) }, ...replyBody } })
    } catch (e) {
      chat.hold({ ...p, failed: true })
      toast(e instanceof Error ? e.message : "That voice note didn't go through.", 'bad')
    }
  }

  // Location opens WhatsApp's send screen: the map, where you are, or a pin anywhere (components/chat/location.tsx).
  const [locating, setLocating] = useState(false)
  const [placeOf, setPlaceOf] = useState<ChatItem>()
  const sendPlace = (place: Place) => {
    setLocating(false)
    chat.send({ kind: 'location', text: '', location: place, ...(reply ? { replyTo: reply } : {}), body: { location: place, ...replyBody } })
    setReply(undefined)
    setAtBottom(true)
  }

  const openMedia = (f: ChatFile) => {
    const shown: Shown[] = all.flatMap((i) => (i.files ?? []).filter((x) => !x.doc && /^(image|video)\//.test(x.mime)).map((file) => ({ file, at: i.at, from: i.from, ...(i.id.startsWith('p:') ? {} : { id: i.id }), ...(i.text ? { caption: i.text } : {}), ...(i.starred ? { starred: true } : {}) })))
    setViewer({ all: shown, start: Math.max(0, shown.findIndex((s) => s.file.url === f.url)) })
  }

  const dragFrom = useRef<number | undefined>(undefined)
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
  const shareItem = useCallback((i: ChatItem) => {
    const f = i.files?.find((x) => /^(image|video)\//.test(x.mime))
    void (async () => {
      try {
        if (f && navigator.canShare) {
          const blob = await (await fetch(f.url)).blob()
          const file = new File([blob], f.name ?? `impulse.${(f.mime.split('/')[1] ?? 'jpg').replace('jpeg', 'jpg')}`, { type: f.mime })
          if (navigator.canShare({ files: [file] })) return void (await navigator.share({ files: [file], ...(i.text ? { text: i.text } : {}) }))
        }
        await navigator.share(i.preview ? { title: i.preview.title, url: i.preview.url } : { text: i.text })
      } catch {
        /* the sheet was closed */
      }
    })()
  }, [])
  const quoteOf = (i: ChatItem): ReplyTo => ({ id: i.id, from: i.from, text: i.text || (i.kind === 'voice' ? 'Voice note' : i.kind === 'location' ? 'Location' : i.files?.length ? (/^image/.test(i.files[0]!.mime) ? 'Photo' : /^video/.test(i.files[0]!.mime) ? 'Video' : (i.files[0]!.name ?? 'Document')) : '') })
  const actable = (i: ChatItem) => !i.id.startsWith('p:') && i.kind !== 'call' && i.kind !== 'note'
  // A swipe to the right replies, as in WhatsApp: the reply opens with the keyboard, inside the same touch.
  const allRef = useRef(all)
  allRef.current = all
  // When a swipe that opened a reply was really the phone going back (the chat closes right after it), that
  // reply is not kept for the next visit.
  const swipedAt = useRef(0)
  useEffect(
    () => () => {
      if (Date.now() - swipedAt.current < 1200) {
        try {
          sessionStorage.removeItem(`impulse:chat-reply:${thread}`)
        } catch {
          /* nothing kept */
        }
      }
    },
    [thread],
  )
  useSwipeToReply(scroller, (id) => {
    const i = allRef.current.find((x) => x.id === id)
    if (!i) return
    swipedAt.current = Date.now()
    setReply(quoteOf(i))
    composer.current?.focus()
  })
  // Press and hold (or right-click) a message for its reactions and actions. One set of handlers for the whole
  // conversation, so a redraw in the middle of a hold cannot lose its timer; the lift is never a tap (lib/gesture.ts).
  const press = useMemo(
    () =>
      longPress((row, at) => {
        const i = allRef.current.find((x) => x.id === row.dataset.swipe)
        const el = row.querySelector<HTMLElement>('[data-bubble]')
        if (!i || !el) return
        tickAtLift(at.x, at.y, 20)
        // On a computer a right-click opens the actions as a card at the pointer; on a phone the message lifts.
        setAction(habits() === 'web' ? { item: i, el, mode: 'actions', anchor: new DOMRect(at.x, at.y, 0, 0) } : { item: i, el })
      }, 420),
    [],
  )
  const gestures = (i: ChatItem) => (actable(i) ? { 'data-swipe': i.id, ...press } : {})
  useEffect(() => {
    if (!desk) return
    // A sheet or dialog open over the chat takes Esc for itself: closing it must not also drop the selection or the reply
    // underneath. The docked search is one of them on a computer: its panel closes on Esc by itself.
    const over = !!(panel || action || viewer || forwarding || deleting || whenTap || reactionsOf || picked || calling || locating || placeOf || find !== undefined)
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !over) {
        if (selecting) (e.preventDefault(), setSelecting(undefined))
        else if (reply) (e.preventDefault(), setReply(undefined))
        return
      }
      if (!over && !selecting && startsTyping(e)) composer.current?.focus()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [desk, reply, find, panel, action, viewer, selecting, forwarding, deleting, whenTap, reactionsOf, picked, calling, locating, placeOf])

  return (
    <DockPanels.Provider value>
    <div
      ref={frame}
      data-look={ios ? 'ios' : 'android'}
      // WhatsApp's message size on an iPhone, 17 (16 on Android, 15 with a mouse).
      className={cn('chat relative flex h-dvh flex-col overflow-hidden bg-[var(--chat-bg)] sm:h-full', ios ? 'chat-ios' : '', habits() === 'android' ? 'chat-android' : '', desk ? 'chat-web' : '', docked ? 'sm:pr-[24rem]' : '')}
      // On a laptop, files dropped anywhere on the chat open the send screen, as dragging onto WhatsApp does.
      onDragEnter={(e) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), setDropping(true))}
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), (e.dataTransfer.dropEffect = 'copy'))}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(false)
        const files = [...e.dataTransfer.files].slice(0, 10)
        if (files.length) setPicked({ files, document: !files.every((f) => /^(image|video)\//.test(f.type)) })
      }}
    >
      {dropping ? (
        <div className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--chat-ink)] bg-[var(--chat-surface)]/85 text-[17px] font-medium text-[var(--chat-ink)]">Drop files here to send them</div>
      ) : null}
      {/* Header: on an iPhone, WhatsApp's floating round buttons and the name in a pill, over the wallpaper. */}
      {ios && find === undefined ? (
        // Measured from the owner's screenshot of WhatsApp at 3x (2026-12-03): round buttons and the name pill
        // 45 pt tall with a hairline, 15.67 pt from the sides, 7.67 pt apart, at the top of the page.
        <header className="absolute inset-x-0 top-0 z-20 flex items-center gap-[7.67px] bg-gradient-to-b from-[var(--chat-wall)] via-[var(--chat-wall)]/85 to-transparent px-[15.67px] pb-3 pt-[max(8px,calc(env(safe-area-inset-top)-0.33px))] text-[var(--chat-head-ink)]">
          <button type="button" onClick={goBack} className="chat-glass flex size-[44.33px] shrink-0 items-center justify-center rounded-full" aria-label="Back to chats">
            <ChevronLeft className="size-6" />
          </button>
          <button type="button" onClick={() => setPanel({ kind: 'about' })} className="chat-glass flex h-[44.33px] min-w-0 items-center gap-2.5 rounded-full pl-[2.33px] pr-[17px] text-left">
            <span className="size-[39.33px] shrink-0 overflow-hidden rounded-full bg-ink">
              {isGroup ? <GroupFace picture={chat.info?.picture} size="sm" /> : <ImpulseAvatar className="size-full" />}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[16px] font-semibold leading-tight">{title}</span>
              <span className={cn('block truncate text-[12.5px] leading-tight', chat.busy ? 'text-[var(--chat-head-ink)]' : 'text-[var(--chat-meta)]')}>
                {isGroup ? (chat.busy ? 'Impulse is typing…' : (chat.info?.members?.map((m) => m.name).join(', ') ?? '')) : presence(chat.busy)}
              </span>
            </span>
          </button>
          <span className="flex-1" />
          {isGroup ? null : (
            <button type="button" onClick={() => setCalling(true)} className="chat-glass flex size-[44.33px] shrink-0 items-center justify-center rounded-full" aria-label="Voice call">
              <Phone className="size-[21px]" />
            </button>
          )}
        </header>
      ) : (
      // On a computer WhatsApp Web's: 64 tall, on the conversation's own background with no line under it (the
      // owner's WhatsApp Web, measured 2026-12-04).
      <header className={cn('z-20 flex items-center gap-1 px-1 pb-1.5 pt-[max(0.375rem,var(--status-clear))] text-[var(--chat-head-ink)] sm:px-3', desk ? 'bg-[var(--chat-head)] shadow-[0_1px_4px_rgb(10_10_10/0.12)] sm:h-16 sm:py-0' : 'border-b border-[var(--chat-line)] bg-[var(--chat-head)]')}>
        {find !== undefined && !desk ? (
          <>
            <button type="button" onClick={() => (setFind(undefined), setFindAt(0))} className="flex size-10 items-center justify-center rounded-full hover:bg-[var(--chat-press)]" aria-label="Close search">
              <ArrowLeft className="size-6" strokeWidth={1.75} />
            </button>
            <input autoFocus value={find} onChange={(e) => (setFind(e.target.value), setFindAt(0))} placeholder="Search…" aria-label="Search the conversation" className="h-10 min-w-0 flex-1 bg-transparent text-[16px] outline-none" />
            <span className="px-1 text-xs text-[var(--chat-meta)]">{find.length > 1 ? `${matches.length ? findAt + 1 : 0}/${matches.length}` : ''}</span>
            <button type="button" disabled={findAt >= matches.length - 1} onClick={() => setFindAt((n) => n + 1)} className="flex size-10 items-center justify-center rounded-full disabled:opacity-30" aria-label="Earlier match">
              <ChevronDown className="size-5 rotate-180" />
            </button>
            <button type="button" disabled={findAt <= 0} onClick={() => setFindAt((n) => n - 1)} className="flex size-10 items-center justify-center rounded-full disabled:opacity-30" aria-label="Later match">
              {/* A double chevron on Android, a single one on an iPhone, as WhatsApp. */}
              {habits() === 'android' ? <ChevronsDown className="size-5" /> : <ChevronDown className="size-5" />}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={goBack} className="flex h-10 items-center rounded-full pl-1 hover:bg-[var(--chat-press)] sm:hidden" aria-label="Back to chats">
              <ArrowLeft className="size-6" strokeWidth={1.75} />
            </button>
            <button type="button" onClick={() => setPanel({ kind: 'about' })} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-0.5 pl-1 text-left">
              <span className="relative size-10 shrink-0 overflow-hidden rounded-full bg-ink">
                {isGroup ? <GroupFace picture={chat.info?.picture} size="sm" /> : <ImpulseAvatar className="size-full" />}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[16px] font-semibold leading-tight">{title}<span className="sr-only">, open info</span></span>
                <span className={cn('block truncate text-[13px] leading-tight', chat.busy || habits() === 'android' ? 'text-[var(--chat-head-ink)]' : 'text-[var(--chat-meta)]')}>
                  {isGroup ? (chat.busy ? 'Impulse is typing…' : (chat.info?.members?.map((m) => m.name).join(', ') ?? '')) : presence(chat.busy)}
                </span>
              </span>
            </button>
            {isGroup ? null : (
              <button type="button" onClick={() => setCalling(true)} className="flex size-11 items-center justify-center rounded-full hover:bg-[var(--chat-press)]" aria-label="Voice call">
                <Phone className="size-[21px]" strokeWidth={1.75} />
              </button>
            )}
            <button type="button" onClick={() => (setPanel(undefined), setFind(''))} className="hidden size-11 items-center justify-center rounded-full hover:bg-[var(--chat-press)] sm:flex" aria-label="Search">
              <Search className="size-[22px]" />
            </button>
            <MenuRoot>
              <MenuTrigger className="flex size-11 items-center justify-center rounded-full hover:bg-[var(--chat-press)]" aria-label="More options">
                <MoreVertical className="size-[21px]" strokeWidth={1.75} />
              </MenuTrigger>
              <MenuContent>
                <MenuItem onSelect={() => setPanel({ kind: 'media' })}>Media, links and docs</MenuItem>
                <MenuItem onSelect={() => (setPanel(undefined), setFind(''))}>Search</MenuItem>
                {isGroup && chat.info?.invite ? <MenuItem onSelect={() => void navigator.clipboard?.writeText(chat.info!.invite!).then(() => toast('Invite link copied'))}>Copy invite link</MenuItem> : null}
                <MenuItem onSelect={() => void navigate({ to: '/settings' })}>Settings</MenuItem>
                <MenuItem onSelect={() => void navigate({ to: '/vault' })}>Vault</MenuItem>
                <MenuItem onSelect={() => void navigate({ to: '/connections' })}>Connections</MenuItem>
              </MenuContent>
            </MenuRoot>
          </>
        )}
      </header>
      )}

      <PushAsk />
      {/* A voice note from another chat still playing: on an iPhone under the floating header, else in line. */}
      <MiniPlayer hideIn={thread} className={ios && find === undefined ? 'absolute inset-x-0 top-[calc(max(0.5rem,var(--status-clear))+3.75rem)] z-20' : ''} />
      {/* The conversation */}
      <div
        ref={scroller}
        onScroll={onScroll}
        // The keyboard stays up when the conversation is tapped (Android and laptops), and goes away on a drag downwards.
        onMouseDown={(e) => {
          // Not on an iPhone: cancelling this there breaks taps (Telegram's own helper skips iOS for the same reason), so a tap on the conversation is left to iOS.
          if (!ios && keyboard && !(e.target as HTMLElement).closest('a, button, input, textarea, video, audio, [role=slider]')) e.preventDefault()
        }}
        onTouchStart={(e) => (dragFrom.current = e.touches[0]?.clientY)}
        onTouchMove={(e) => {
          if (!keyboard || dragFrom.current === undefined) return
          if ((e.touches[0]?.clientY ?? 0) - dragFrom.current > 70) {
            dragFrom.current = undefined
            ;(document.activeElement as HTMLElement | null)?.blur?.()
          }
        }}
        className={cn('chat-wallpaper relative flex-1 overflow-y-auto overflow-x-hidden overscroll-contain pb-2', ios && find === undefined ? 'pt-[calc(var(--status-clear)+4.25rem)]' : '')} role="log" aria-live="polite" aria-label={`Conversation with ${title}`}>
        {chat.more ? <div className="py-3 text-center text-xs text-[var(--chat-meta)]">Loading earlier messages…</div> : null}
        {!chat.loaded && !chat.error ? (
          <div className="space-y-3 p-4" role="status" aria-busy="true">
            <span className="sr-only">Loading</span>
            {[60, 40, 75, 50].map((w, n) => <div key={n} className={cn('h-10 rounded-lg bg-[var(--chat-surface)]/70', n % 2 ? 'ml-auto' : '')} style={{ width: `${w}%` }} />)}
          </div>
        ) : null}
        {chat.loaded && !all.length ? <Welcome isGroup={isGroup} onPick={sendText} /> : null}
        {!isGroup && chat.loaded ? (
          <div className="mx-auto my-3 max-w-sm rounded-[11px] bg-[var(--chat-note)] px-3 py-2 text-center text-[12.5px] leading-snug text-[var(--chat-ink-soft)]">
            Your whole conversation with Impulse, from every app, is here. Messages sent on WhatsApp, Messages, Telegram or email are marked.
          </div>
        ) : null}
        {days.map((d) => (
          <section key={d.day} aria-label={dayLabel(d.at)}>
            {/* The day on a hairline (Campfire's day separator), floating at the top while the conversation scrolls. Kept
                Impulse's own: the owner did not want WhatsApp's chip here (2026-12-04). */}
            <div data-day className={cn('pointer-events-none sticky z-10 my-3 flex items-center gap-3 px-4', ios && find === undefined ? 'top-1' : 'top-2')}>
              <span className="chat-day-line h-px flex-1 bg-[var(--chat-line)]" aria-hidden />
              <span className="rounded-full bg-[var(--chat-bg)] px-3 py-1 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--chat-ink-soft)] ring-1 ring-[var(--chat-line)]">{dayLabel(d.at)}</span>
              <span className="chat-day-line h-px flex-1 bg-[var(--chat-line)]" aria-hidden />
            </div>
            {d.rows.map(({ item, first, last, label }) => (
              <div key={item.cid ?? item.id} id={`m-${item.id}`} className={cn('relative', fresh(item) ? (item.from === 'me' ? 'chat-in-mine' : 'chat-in-theirs') : '')}>
                {firstUnread && firstUnread.id === item.id ? (
                  <div id={`unread-${thread}`} className="my-3 flex items-center gap-3 px-4 text-bad">
                    <span className="h-px flex-1 bg-current opacity-50" aria-hidden />
                    <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em]">{unreadCount} new message{unreadCount > 1 ? 's' : ''}</span>
                    <span className="h-px flex-1 bg-current opacity-50" aria-hidden />
                  </div>
                ) : null}
                <div
                  {...(selecting ? {} : gestures(item))}
                  // While selecting, a tap anywhere on a message picks it or puts it back (WhatsApp's Select).
                  onClickCapture={selecting && actable(item) ? (e) => (e.preventDefault(), e.stopPropagation(), toggle(item.id)) : undefined}
                  role={selecting && actable(item) ? 'checkbox' : undefined}
                  aria-checked={selecting && actable(item) ? selecting.includes(item.id) : undefined}
                  aria-label={selecting && actable(item) ? `${names(item.from)}: ${item.text || item.kind}` : undefined}
                  // Reached with Tab and ticked with Space or Enter too, as a checkbox is (review of PR #243, R14.21).
                  tabIndex={selecting && actable(item) ? 0 : undefined}
                  onKeyDown={selecting && actable(item) ? (e) => (e.key === ' ' || e.key === 'Enter') && e.target === e.currentTarget && (e.preventDefault(), toggle(item.id)) : undefined}
                  className={cn('chat-row touch-pan-y select-none sm:select-text', selecting ? 'flex cursor-pointer items-center' : '')}
                >
                  {selecting && actable(item) ? (
                    <span className={cn('ml-3 flex size-[22px] shrink-0 items-center justify-center rounded-full border-2', selecting.includes(item.id) ? 'border-[var(--chat-ink)] bg-[var(--chat-ink)] text-[var(--chat-bg)]' : 'border-[var(--color-field)]')} aria-hidden>
                      {selecting.includes(item.id) ? <Check className="size-3.5" strokeWidth={3} /> : null}
                    </span>
                  ) : null}
                  <div className="min-w-0 flex-1">
                  <Bubble
                    item={item}
                    first={first}
                    last={last}
                    label={label}
                    status={statusOf(item)}
                    find={find && find.length > 1 ? find : undefined}
                    group={isGroup}
                    thread={thread}
                    names={names}
                    slot={slot}
                    onReactions={(i) => setReactionsOf(i.id)}
                    highlighted={flash === item.id}
                    onOpenMedia={openMedia}
                    onJump={jump}
                    onReact={(i, e) => void chat.react(i.id, e)}
                    onMenu={selecting ? undefined : (el, anchor, mode) => setAction({ item, el, anchor, mode })}
                    onRetry={() => (item.cid ? chat.retry(item.cid) : undefined)}
                    progress={item.id.startsWith('p:') ? chat.pending.find((x) => x.cid === item.cid)?.progress : undefined}
                    onCancel={item.cid && going.current.has(item.cid) ? () => (going.current.get(item.cid!)?.abort(), going.current.delete(item.cid!), chat.drop(item.cid!)) : undefined}
                    onOpenCall={(i) => setPanel({ kind: 'call', item: i })}
                    onOpenLocation={setPlaceOf}
                    onShare={canShare && !selecting ? shareItem : undefined}
                    onInfo={desk && !selecting ? (i) => setPanel({ kind: 'info', item: i }) : undefined}
                  />
                  </div>
                </div>
              </div>
            ))}
          </section>
        ))}
        {/* A group with only you in it: how to bring people in, right where it starts, as WhatsApp offers after a
            group is made. The same link is under the group's info (Invite to group via link). */}
        {isGroup && chat.loaded && chat.info?.invite && (chat.info.members?.length ?? 0) <= 1 ? (
          <div className="my-3 flex justify-center px-3">
            <button
              type="button"
              onClick={() => void (typeof navigator.share === 'function' ? navigator.share({ title, url: chat.info!.invite! }).catch(() => {}) : navigator.clipboard?.writeText(chat.info!.invite!).then(() => toast('Invite link copied')))}
              className="chat-hover-ring flex items-center gap-2 rounded-full bg-[var(--chat-float)] px-4 py-2 text-[15px] font-medium text-[var(--chat-ink)] ring-1 ring-[var(--chat-line)] active:opacity-70"
            >
              <UserPlus className="size-[18px]" aria-hidden /> Invite people
            </button>
          </div>
        ) : null}
        {chat.busy ? (
          // WhatsApp's (the owner's screenshots, 2026-12-04): a small bubble 39 by 31 where Impulse's next message will
          // start, with its tail, and three grey dots 5.3 across that brighten in turn. Eases in, rising a little; a
          // message arriving takes its place at once. On a computer as far in as the messages, 60 on a wide screen.
          <div className={cn('mt-2 flex', ios ? (isGroup ? 'pl-[45px]' : 'pl-4') : isGroup ? cn('pl-[48px] sm:pl-[52px]', habits() === 'web' && 'lg:pl-[96px]') : cn('pl-3 sm:pl-4', habits() === 'web' && 'lg:pl-[60px]'))} role="status" aria-label="Impulse is typing" style={typingRises.current ? { animation: 'chat-typing-in 260ms cubic-bezier(0.2, 0.8, 0.2, 1) both' } : undefined}>
            <div className={cn('relative isolate flex h-[31px] w-[39px] items-center justify-center gap-[3px] rounded-[var(--br)] bg-[var(--chat-in)] text-[length:var(--chat-text)] shadow-[var(--chat-bshadow)]', ios ? '' : 'rounded-tl-none')}>
              <Tail mine={false} foot={ios} corner={15.5} />
              {[0, 1, 2].map((n) => <span key={n} className="chat-typing-dot size-[5.3px] rounded-full bg-[var(--chat-meta)]" style={{ animationDelay: `${n * 0.2}s` }} aria-hidden />)}
            </div>
          </div>
        ) : null}
        {chat.error ? <div role="alert" className="mx-auto my-3 w-fit rounded-[11px] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-1.5 text-center text-xs text-bad">{chat.error}</div> : null}
      </div>

      {!atBottom || landing ? (
        // The press does not take focus, so an open keyboard stays open while it scrolls, as Send does (the owner). A
        // tick under the finger as it goes down, on Android and on an iPhone (the owner, 2026-12-05).
        <button ref={hapticTap} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => (tick(20), toBottom())} className={cn(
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
          style={{ bottom: barHeight + (habits() === 'android' ? 13 : habits() === 'web' ? 11 : 12) }} aria-label={newCount ? `${newCount} new messages, jump to latest` : 'Jump to latest'}>
          {habits() === 'android' ? <SymbolDoubleDown className="size-[22px]" /> : habits() === 'web' ? <SymbolArrowDownRounded className="size-6" /> : <ChevronDown className="size-5" strokeWidth={2} />}
          {newCount ? <span className="absolute -right-1 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--chat-ink)] px-1 text-[11px] font-semibold text-[var(--chat-bg)]">{newCount}</span> : null}
        </button>
      ) : null}

      {/* Everything under the conversation (the field with its reply, link and picked files, or the selection bar),
          measured so the jump-down button always floats just above it. */}
      <div ref={bottomBar} className="relative z-10 shrink-0">
      {selecting ? (
        // WhatsApp's bar for picked messages, in place of the field: how many, then Star, Copy, Forward and Delete.
        <div role="toolbar" aria-label={`${selecting.length} selected`} className="z-10 flex items-center gap-1 border-t border-[var(--chat-line)] bg-[var(--chat-bg)] px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 sm:px-4">
          <button type="button" onClick={() => setSelecting(undefined)} className="chat-hover-ring flex size-11 items-center justify-center rounded-full" aria-label="Cancel selection">
            <X className="size-5" />
          </button>
          <span className="flex-1 text-[15px] font-medium" aria-live="polite">{selecting.length} selected</span>
          {(() => {
            const picked = all.filter((i) => selecting.includes(i.id))
            const allStarred = picked.every((i) => i.starred)
            const btn = 'chat-hover-ring flex size-11 items-center justify-center rounded-full text-[var(--chat-ink)]'
            return (
              <>
                <button type="button" onClick={() => (picked.forEach((i) => star(i.id, !allStarred)), setSelecting(undefined))} className={btn} aria-label={allStarred ? 'Unstar' : 'Star'}>
                  {allStarred ? <StarOff className="size-5" /> : <Star className="size-5" />}
                </button>
                {/* Copy only when there are words to copy: photos alone would empty the clipboard and still say copied. */}
                <button type="button" disabled={!picked.some((i) => i.text)} onClick={() => void navigator.clipboard?.writeText(picked.map((i) => i.text).filter(Boolean).join('\n\n')).then(() => (toast(picked.length > 1 ? `${picked.length} messages copied` : 'Copied'), setSelecting(undefined)))} className={cn(btn, 'disabled:opacity-30')} aria-label="Copy">
                  <Copy className="size-5" />
                </button>
                <button type="button" onClick={() => setForwarding(picked.map((i) => i.id))} className={btn} aria-label="Forward">
                  <Forward className="size-5" />
                </button>
                <button type="button" onClick={() => setDeleting(picked.map((i) => i.id))} className={cn(btn, 'text-bad')} aria-label="Delete">
                  <Trash2 className="size-5" />
                </button>
              </>
            )
          })()}
        </div>
      ) : (
        <Composer
        reply={reply}
        replyColour={reply ? (reply.from === 'me' ? 'var(--chat-tick-read)' : `var(--chat-sender-${isGroup ? slot(reply.from) : 2})`) : undefined}
        names={names}
        draftKey={`impulse:draft:${thread}`}
        onCancelReply={() => setReply(undefined)}
        onSend={sendText}
        onFiles={(files, document) => setPicked({ files, document })}
        onLocation={() => setLocating(true)}
        onVoice={(r) => void sendVoice(r)}
        ios={ios}
        keyboard={keyboard}
        handle={composer}
      />
      )}
      </div>

      {whenTap ? <WhenSheet tap={whenTap} onAsk={isGroup ? undefined : (t) => sendText(t)} onClose={() => setWhenTap(undefined)} /> : null}
      {(() => {
        const it = reactionsOf ? all.find((x) => x.id === reactionsOf) : undefined
        if (!it || !it.reactions?.length) return null
        return (
          <ReactionsSheet
            item={it}
            names={names}
            face={(from) => (from === 'me' ? <MyFace /> : <SenderPicture from={from} name={names(from)} n={slot(from)} />)}
            onClose={() => setReactionsOf(undefined)}
            onRemove={() => (void chat.react(it.id, ''), setReactionsOf(undefined))}
            onAdd={() => {
              setReactionsOf(undefined)
              // The picker of emoji, as the message's own: its menu on a phone, its reactions card on a computer.
              const el = document.querySelector<HTMLElement>(`#m-${CSS.escape(it.id)} [data-bubble]`)
              if (el) setAction(habits() === 'web' ? { item: it, el, mode: 'react', anchor: el.getBoundingClientRect() } : { item: it, el })
            }}
          />
        )
      })()}
      {action ? (
        <MessageMenu
          target={action}
          mine={action.item.from === 'me'}
          onClose={() => setAction(undefined)}
          onReact={(e) => (void chat.react(action.item.id, e), setAction(undefined))}
          onReply={() => (setReply(quoteOf(action.item)), setAction(undefined), composer.current?.focus())}
          // Each opens once the menu has gone, so an iPhone's swipe back from it shows the chat, not the menu (back.ts).
          onInfo={() => handOff(() => setAction(undefined), () => setPanel({ kind: 'info', item: action.item }))}
          onForward={() => handOff(() => setAction(undefined), () => setForwarding([action.item.id]))}
          onSelect={() => handOff(() => setAction(undefined), () => setSelecting([action.item.id]))}
          onStar={(on) => (star(action.item.id, on), setAction(undefined))}
          onDelete={() => handOff(() => setAction(undefined), () => setDeleting([action.item.id]))}
        />
      ) : null}
      {picked ? <SendMedia files={picked.files} document={picked.document} to={title} onClose={() => setPicked(undefined)} onSend={(c, f, doc) => void sendFiles(c, f, doc)} /> : null}
      {viewer ? (
        <Viewer
          all={viewer.all}
          start={viewer.start}
          names={names}
          onClose={() => setViewer(undefined)}
          onForward={(s) => s.id && setForwarding([s.id])}
          onStar={(s, on) => s.id && (star(s.id, on), setViewer((v) => v && { ...v, all: v.all.map((x) => (x.id === s.id ? { ...x, starred: on } : x)) }))}
          onDelete={(s) => s.id && setDeleting([s.id])}
        />
      ) : null}
      {forwarding ? <ForwardPicker ids={forwarding} items={forwarding.flatMap((id) => all.filter((i) => i.id === id))} onClose={() => setForwarding(undefined)} onSent={() => (setSelecting(undefined), void chat.refresh())} /> : null}
      {deleting ? (
        <Sheet title={deleting.length > 1 ? `Delete ${deleting.length} messages?` : 'Delete message?'} onClose={() => setDeleting(undefined)}>
          <p className="px-6 pb-3 text-center text-[14px] text-[var(--chat-meta)]">It is removed from your Chat. What Impulse has already read, it has read.</p>
          <button type="button" onClick={() => deleteNow(deleting)} className="flex w-full items-center justify-center px-5 py-3.5 text-[16px] font-medium text-bad active:bg-[var(--chat-press)]">
            Delete for me
          </button>
          <button type="button" onClick={() => setDeleting(undefined)} className="flex w-full items-center justify-center border-t border-[var(--chat-line)] px-5 py-3.5 text-[16px] active:bg-[var(--chat-press)]">
            Cancel
          </button>
        </Sheet>
      ) : null}
      {panel?.kind === 'call' && panel.item ? <CallDetails item={panel.item} onClose={() => setPanel(undefined)} onCall={isGroup ? undefined : () => (setPanel(undefined), setCalling(true))} /> : null}
      {panel?.kind === 'info' && panel.item ? (
        <MessageInfo
          item={panel.item}
          read={statusOf(panel.item) === 'read'}
          readAt={all.find((i) => i.from !== 'me' && i.kind !== 'call' && i.kind !== 'note' && i.at > panel.item!.at)?.at}
          bubble={<Bubble item={panel.item} first last status={statusOf(panel.item)} group={isGroup} thread={thread} names={names} slot={slot} onOpenMedia={openMedia} onJump={() => {}} />}
          onClose={() => setPanel(undefined)}
        />
      ) : null}
      {panel?.kind === 'about' ? (
        <AboutPanel
          thread={thread}
          members={chat.info?.members}
          onStarred={() => setPanel({ kind: 'starred' })}
          onLeft={() => void navigate({ to: '/chats', replace: true })}
          title={title}
          picture={chat.info?.picture}
          isGroup={isGroup}
          subtitle={isGroup ? (chat.info?.members?.map((m) => m.name).join(', ') ?? '') : 'Your assistant'}
          invite={chat.info?.invite}
          onClose={() => setPanel(undefined)}
          onCall={isGroup ? undefined : () => (setPanel(undefined), setCalling(true))}
          onSearch={() => (setPanel(undefined), setFind(''))}
          onMedia={() => setPanel({ kind: 'media' })}
        />
      ) : null}
      {find !== undefined && desk && !panel ? (
        // On a computer, as WhatsApp Web: the search opens beside the conversation and lists what it finds, newest
        // first; a click goes to the message.
        <Panel title="Search messages" onClose={() => (setFind(undefined), setFindAt(0))}>
          <div className="p-3">
            <label className="flex h-10 items-center gap-2 rounded-full bg-[var(--chat-search)] px-3.5 text-[var(--chat-meta)] focus-within:shadow-[0_0_0_3px_var(--chat-ring)]">
              <Search className="size-[18px] shrink-0" aria-hidden />
              <input autoFocus value={find} onChange={(e) => (setFind(e.target.value), setFindAt(0))} placeholder="Search" aria-label="Search the conversation" className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-[var(--chat-ink)] outline-none placeholder:text-[var(--chat-meta)]" />
            </label>
          </div>
          {find.length > 1 ? (
            matches.length ? (
              <ul aria-label={`${matches.length} found`}>
                {[...matches].reverse().map((m, n) => (
                  <li key={m.id}>
                    <button type="button" onClick={() => (findAt === n ? jump(m.id) : setFindAt(n))} aria-current={findAt === n ? 'true' : undefined} className={cn('block w-full border-b border-[var(--chat-line)] px-4 py-2.5 text-left hover:bg-[var(--chat-press)]', findAt === n ? 'bg-[var(--chat-selected)]' : '')}>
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
      ) : null}
      {panel?.kind === 'starred' ? <StarredPanel onClose={() => setPanel(undefined)} /> : null}
      {panel?.kind === 'media' ? <MediaPanel items={all} onClose={() => setPanel(undefined)} onOpen={(f) => (setPanel(undefined), openMedia(f))} /> : null}
      {locating ? <LocationPicker onSend={sendPlace} onClose={() => setLocating(false)} /> : null}
      {placeOf?.location ? <LocationView place={placeOf.location} who={names(placeOf.from)} when={`${dayLabel(placeOf.at)}, ${timeLabel(placeOf.at)}`} onClose={() => setPlaceOf(undefined)} /> : null}
      {calling ? <CallSheet onClose={() => (setCalling(false), void chat.refresh())} /> : null}
      {find !== undefined && !desk && !matches.length && find.length > 1 ? (
        <div className="pointer-events-none absolute inset-x-0 top-20 z-30 flex justify-center">
          <span className="rounded-full bg-ink px-3 py-1 text-xs text-paper">No matches</span>
        </div>
      ) : null}
    </div>
    </DockPanels.Provider>
  )
}

/** The first time, with nothing said yet: a greeting and three things to ask. */
function Welcome({ isGroup, onPick }: { isGroup: boolean; onPick: (t: string) => void }) {
  if (isGroup)
    return (
      <div className="mx-auto mt-10 max-w-xs rounded-xl bg-[var(--chat-note)] p-4 text-center text-sm text-[var(--chat-ink-soft)]">
        Say hello. Impulse reads the group and joins in when it can help with plans, bookings and splitting costs.
      </div>
    )
  const ideas = ['Book a table for two tomorrow at 8', 'Remind me to call Mum on Sunday', 'Find me the cheapest flight to Goa next month']
  return (
    <div className="mx-auto mt-8 flex max-w-sm flex-col items-center px-4 text-center">
      <ImpulseAvatar className="size-16" />
      <h1 className="mt-3 font-serif text-2xl">Hi, I'm Impulse</h1>
      <p className="mt-1 text-sm text-[var(--chat-ink-soft)]">Tell me what you need done. I can book, buy, remind, call and chase for you.</p>
      <div className="mt-4 flex w-full flex-col gap-2">
        {ideas.map((t) => (
          <button key={t} type="button" onClick={() => onPick(t)} className="rounded-full bg-[var(--chat-surface)] px-4 py-2.5 text-sm shadow-sm hover:bg-[var(--chat-surface)]/80">
            {t}
          </button>
        ))}
      </div>
    </div>
  )
}



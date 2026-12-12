// The conversation on screen: asked for when it opens, when the tab's live stream (lib/live.ts) says this chat
// changed or has just connected, and when the screen comes back into view (an unchanged answer is a 304 and costs
// almost nothing). While the stream cannot connect it is asked for every 10 s instead. Older pages load on scrolling
// up, and messages written here are shown at once and replaced by the stored copy when it arrives. The server learns
// the chat is open from the asking and from the stream, and that it was put away from /api/chat/away, so a message
// then needs a notification.
import { readCache, writeCache, type ThreadInfo } from '@/lib/chat-cache'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '@/lib/api'
import { merge, newId, type ChatFile, type ChatItem } from '@/lib/chat'
import { liveLooking, onLive, SLOW_CHAT_MS, startLive, useLiveState } from '@/lib/live'
import { unsentKey } from '@/lib/keys'

export interface Pending {
  cid: string
  at: string
  text: string
  replyTo?: { id: string; text: string; from: string }
  files?: ChatFile[]
  kind: ChatItem['kind']
  location?: { lat: number; lon: number; label?: string; address?: string }
  audio?: ChatFile
  /** The card shown above the field while it was typed, shown on the message at once. */
  preview?: ChatItem['preview']
  failed?: boolean
  /** Refused for good (too long, not allowed): sending it again would only be refused again, so it is not kept. */
  refused?: boolean
  /** How far its files have gone up, 0 to 1. */
  progress?: number
  /** What to send again on a retry. */
  body: Record<string, unknown>
  /** A retry that starts over (a file is uploaded again), for messages whose files or sound have not gone up yet. */
  again?: () => void
  /** What to show for it after the chat is opened again: its files and sound at their stored addresses, not the phone's. */
  kept?: Pick<Pending, 'files' | 'audio'>
}

/**
 * Messages the server has not stored yet are kept on the phone, so closing the app or a reload does not lose them,
 * and sent again with the same id when the chat opens: the server stores an id once (POST /api/chat/send). Only one
 * that can be sent as it is is kept, never one whose file is still going up.
 */
function readUnsent(thread: string): Pending[] {
  try {
    const list = JSON.parse(localStorage.getItem(unsentKey(thread)) ?? '[]') as Pending[]
    return Array.isArray(list) ? list.filter((p) => typeof p?.cid === 'string' && p.body?.id === p.cid).map((p) => ({ ...p, failed: false })) : []
  } catch {
    return []
  }
}
function keepUnsent(thread: string, all: Pending[]) {
  const ready = all.flatMap((p) => {
    if (p.body.id !== p.cid || p.refused) return []
    const { again: _a, kept, failed: _f, progress: _p, ...rest } = p
    const one: Pending = { ...rest, ...kept }
    return [one.files, one.audio ? [one.audio] : undefined].some((list) => list?.some((f) => f.url.startsWith('blob:'))) ? [] : [one]
  })
  try {
    if (ready.length) localStorage.setItem(unsentKey(thread), JSON.stringify(ready))
    else localStorage.removeItem(unsentKey(thread))
  } catch {
    /* storage full or refused: they are still on screen, and sent while the chat stays open */
  }
}

/**
 * One conversation: a chat (the person's own with Impulse, or a group's), or one thread of their own chat (`topic`).
 * `onTopic` hears the thread a reply started, once the server has made it, so the page can open it.
 */
export function useChat(thread: string, topic?: string, onTopic?: (id: string) => void) {
  // A thread is kept on the device apart from the chat it is in.
  const key = topic ? `${thread}:topic:${topic}` : thread
  const heard = useRef(onTopic)
  heard.current = onTopic
  // Replies written on this screen: only one of those opens its thread. One kept from before and sent again when the
  // chat opens (the page was left before its answer came) must not pull the person back into a thread they closed.
  const written = useRef(new Set<string>())
  // What the phone already holds of this chat is shown at once; the server's answer follows behind it (lib/chat-cache.ts).
  const [cached] = useState(() => readCache(key))
  const [items, setItems] = useState<ChatItem[]>(() => cached?.items ?? [])
  const [more, setMore] = useState(() => cached?.more ?? false)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(() => !!cached)
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState<Pending[]>(() => readUnsent(key))
  const [info, setInfo] = useState<ThreadInfo | undefined>(() => cached?.info)
  const etag = useRef<string | undefined>(undefined)
  const moreRef = useRef(more)
  moreRef.current = more
  const loadingOlder = useRef(false)
  const first = useRef(true)
  const inGroup = thread !== 'impulse'
  const q = [inGroup ? `thread=${encodeURIComponent(thread)}` : '', topic ? `topic=${encodeURIComponent(topic)}` : ''].filter(Boolean).join('&')

  const poll = useCallback(async () => {
    try {
      const r = await fetch(`/api/chat${q ? `?${q}` : ''}`, { credentials: 'same-origin', headers: etag.current ? { 'if-none-match': etag.current } : {} })
      if (r.status === 304) return
      const data = (await r.json().catch(() => ({}))) as { items?: ChatItem[]; more?: boolean; busy?: boolean; error?: string; info?: ThreadInfo }
      if (!r.ok) {
        if (r.status === 401) window.location.assign(`/signin?next=${encodeURIComponent(location.pathname)}`)
        throw new ApiError(String(data.error ?? 'Something went wrong.'), r.status, data)
      }
      etag.current = r.headers.get('etag') ?? undefined
      const got = data.items ?? []
      setItems((old) => {
        // The newest page replaces what was there from its oldest item on; older pages already loaded stay.
        const from = got[0]?.at
        const kept = from && old.length ? old.filter((x) => x.at < from) : got.length ? [] : old
        const all = merge(kept, got)
        writeCache(key, { items: all, more: first.current ? !!data.more : moreRef.current, ...(data.info ? { info: data.info } : {}) })
        return all
      })
      setPending((p) => p.filter((x) => !got.some((g) => g.cid === x.cid)))
      setBusy(!!data.busy)
      if (data.info) setInfo(data.info)
      if (first.current) setMore(!!data.more)
      first.current = false
      setLoaded(true)
      setError(undefined)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Can't reach Impulse. Check your connection.")
    }
  }, [q, key])

  // One answer at a time: news that arrives while one is on its way asks once more after it, since that answer may
  // have been made before the change.
  const asking = useRef<Promise<void> | undefined>(undefined)
  const again = useRef(false)
  const refresh = useCallback(async (): Promise<void> => {
    if (asking.current) {
      again.current = true
      return asking.current
    }
    // It lets go the moment its last answer is in, with no wait in between: news that came after that last answer
    // (a message just stored) then starts a fresh one, rather than joining one that is already ending.
    let run: Promise<void> | undefined = undefined
    run = (async () => {
      try {
        do {
          again.current = false
          await poll()
        } while (again.current)
      } finally {
        if (asking.current === run) asking.current = undefined
      }
    })()
    asking.current = run
    await run
  }, [poll])

  // The tab's stream, saying a conversation is on screen while this one is.
  useEffect(() => {
    const stop = startLive()
    const away = liveLooking()
    return () => {
      away()
      stop()
    }
  }, [])
  useEffect(() => onLive((e) => {
    if (e.t === 'ready' || ((e.t === 'thread' || e.t === 'typing') && e.id === thread)) void refresh().catch(() => {})
  }), [thread, refresh])

  // Ask now, and again when the screen comes back into view; say so when it is put away.
  useEffect(() => {
    void refresh().catch(() => {})
    const away = () => {
      if (document.visibilityState === 'hidden') void fetch('/api/chat/away', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
      else void refresh().catch(() => {})
    }
    document.addEventListener('visibilitychange', away)
    window.addEventListener('pagehide', away)
    return () => {
      document.removeEventListener('visibilitychange', away)
      window.removeEventListener('pagehide', away)
      void fetch('/api/chat/away', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
    }
  }, [refresh])

  // While the stream is down, ask every few seconds instead, as long as the screen is visible.
  const down = useLiveState() === 'down'
  useEffect(() => {
    if (!down) return
    let timer: number | undefined
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh().catch(() => {})
      timer = window.setTimeout(tick, SLOW_CHAT_MS)
    }
    timer = window.setTimeout(tick, SLOW_CHAT_MS)
    return () => window.clearTimeout(timer)
  }, [down, refresh])

  const loadOlder = useCallback(async () => {
    if (loadingOlder.current || !more || !items.length) return
    loadingOlder.current = true
    try {
      const data = await api<{ items: ChatItem[]; more: boolean }>(`/chat?${q ? `${q}&` : ''}before=${encodeURIComponent(items[0]!.at)}`)
      setItems((old) => merge(data.items, old))
      setMore(data.more)
    } catch {
      /* tried again on the next scroll */
    } finally {
      loadingOlder.current = false
    }
  }, [more, items, q])

  const deliver = useCallback(
    async (p: Pending) => {
      try {
        const r = await api<{ topic?: string }>('/chat/send', { ...p.body, ...(inGroup ? { thread } : {}), ...(topic ? { topic } : {}) })
        etag.current = undefined
        // A reply that started a thread, or joined one: the page becomes that thread.
        if (r?.topic && p.body.startTopic && written.current.delete(p.cid)) heard.current?.(r.topic)
        void refresh().catch(() => {})
      } catch (e) {
        // A message the server refused for good (too long, not allowed) is marked failed too: the person sees why.
        const refused = e instanceof ApiError && e.status < 500 && e.status !== 429 && e.status !== 401
        setPending((all) => all.map((x) => (x.cid === p.cid ? { ...x, failed: true, refused } : x)))
        if (refused) console.warn(e.message)
      }
    },
    [refresh, inGroup, thread, topic],
  )

  // What is waiting is kept on the phone as it changes; what was kept from before is sent again once, on opening.
  useEffect(() => keepUnsent(key, pending), [key, pending])
  const restored = useRef(pending)
  useEffect(() => {
    for (const p of restored.current) void deliver(p)
    restored.current = []
  }, [deliver])

  /** Shows a message at once and sends it. `body` carries what the server needs beyond the id. */
  const send = useCallback(
    (p: Omit<Pending, 'cid' | 'at' | 'body'> & { body: Record<string, unknown>; cid?: string }) => {
      const cid = p.cid ?? newId()
      const one: Pending = { ...p, cid, at: new Date().toISOString(), body: { ...p.body, id: cid } }
      written.current.add(cid)
      setPending((all) => [...all, one])
      void deliver(one)
      return cid
    },
    [deliver],
  )

  const retry = useCallback(
    (cid: string) => {
      const p = pending.find((x) => x.cid === cid)
      if (!p) return
      // Its files are already up when its body has its id: it is sent again as it was, never uploaded twice.
      if (p.again && p.body.id !== cid) return p.again()
      setPending((all) => all.map((x) => (x.cid === cid ? { ...x, failed: false, refused: false } : x)))
      void deliver({ ...p, failed: false, refused: false })
    },
    [pending, deliver],
  )

  /** Shows a message written elsewhere on this device (a file still uploading) before it is sent. */
  const hold = useCallback((p: Pending) => (written.current.add(p.cid), setPending((all) => [...all.filter((x) => x.cid !== p.cid), p])), [])
  const drop = useCallback((cid: string) => setPending((all) => all.filter((x) => x.cid !== cid)), [])

  const react = useCallback(
    async (id: string, emoji: string) => {
      // Shown at once on the message; the poll brings the stored one.
      setItems((all) => all.map((x) => (x.id === id ? { ...x, reactions: [...(x.reactions ?? []).filter((r) => r.from !== 'me'), ...(emoji ? [{ emoji, from: 'me' }] : [])] } : x)))
      try {
        await api('/chat/react', { id, emoji, ...(inGroup ? { thread } : {}) })
        etag.current = undefined
      } catch {
        /* the next poll puts it back as stored */
      }
    },
    [inGroup, thread],
  )

  /** Changes a message as shown here at once (a star), ahead of the poll. */
  const patch = useCallback((id: string, change: Partial<ChatItem>) => setItems((all) => all.map((x) => (x.id === id ? { ...x, ...change } : x))), [])
  /** Takes messages out of what is shown (deleted from this person's Chat). */
  const remove = useCallback((ids: string[]) => setItems((all) => all.filter((x) => !ids.includes(x.id))), [])

  return { items, more, busy, loaded, error, pending, info, loadOlder, send, retry, react, hold, drop, deliver, patch, remove, refresh }
}

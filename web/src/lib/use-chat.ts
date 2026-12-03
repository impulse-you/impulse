// The conversation on screen: asked for every 2.5 s while the screen is visible (an unchanged answer is a 304
// and costs almost nothing), older pages on scrolling up, and messages written here shown at once and replaced
// by the stored copy when it arrives. The server learns the chat is open from the asking itself, and that it
// was put away from /api/chat/away, so a message then needs a notification.
import { readCache, writeCache } from '@/lib/chat-cache'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '@/lib/api'
import { merge, newId, type ChatFile, type ChatItem } from '@/lib/chat'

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
  /** How far its files have gone up, 0 to 1. */
  progress?: number
  /** What to send again on a retry. */
  body: Record<string, unknown>
  /** A retry that starts over (a file is uploaded again), for messages that carry files or sound. */
  again?: () => void
}

export interface ThreadInfo { title: string; picture?: string; members?: Array<{ id: string; name: string }>; isGroup?: boolean; invite?: string }

const POLL_MS = 2500

export function useChat(thread: string) {
  // What the phone already holds of this chat is shown at once; the server's answer follows behind it (lib/chat-cache.ts).
  const [cached] = useState(() => readCache(thread))
  const [items, setItems] = useState<ChatItem[]>(() => cached?.items ?? [])
  const [more, setMore] = useState(() => cached?.more ?? false)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(() => !!cached)
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState<Pending[]>([])
  const [info, setInfo] = useState<ThreadInfo | undefined>(() => cached?.info)
  const etag = useRef<string | undefined>(undefined)
  const moreRef = useRef(more)
  moreRef.current = more
  const loadingOlder = useRef(false)
  const first = useRef(true)
  const q = thread === 'impulse' ? '' : `thread=${encodeURIComponent(thread)}`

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
        writeCache(thread, { items: all, more: first.current ? !!data.more : moreRef.current, ...(data.info ? { info: data.info } : {}) })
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
  }, [q, thread])

  // Ask now, then every few seconds while the screen is visible; say so when it is put away.
  useEffect(() => {
    let timer: number | undefined
    let stopped = false
    const tick = async () => {
      if (stopped) return
      if (document.visibilityState === 'visible') await poll()
      timer = window.setTimeout(tick, POLL_MS)
    }
    void tick()
    const away = () => {
      if (document.visibilityState === 'hidden') void fetch('/api/chat/away', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
      else {
        window.clearTimeout(timer)
        void tick()
      }
    }
    document.addEventListener('visibilitychange', away)
    window.addEventListener('pagehide', away)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', away)
      window.removeEventListener('pagehide', away)
      void fetch('/api/chat/away', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
    }
  }, [poll])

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
        await api('/chat/send', { ...p.body, ...(q ? { thread } : {}) })
        etag.current = undefined
        void poll()
      } catch (e) {
        // A message the server refused for good (too long, not allowed) is marked failed too: the person sees why.
        setPending((all) => all.map((x) => (x.cid === p.cid ? { ...x, failed: true } : x)))
        if (e instanceof ApiError && e.status < 500 && e.status !== 429) console.warn(e.message)
      }
    },
    [poll, q, thread],
  )

  /** Shows a message at once and sends it. `body` carries what the server needs beyond the id. */
  const send = useCallback(
    (p: Omit<Pending, 'cid' | 'at' | 'body'> & { body: Record<string, unknown>; cid?: string }) => {
      const cid = p.cid ?? newId()
      const one: Pending = { ...p, cid, at: new Date().toISOString(), body: { ...p.body, id: cid } }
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
      if (p.again) return p.again()
      setPending((all) => all.map((x) => (x.cid === cid ? { ...x, failed: false } : x)))
      void deliver({ ...p, failed: false })
    },
    [pending, deliver],
  )

  /** Shows a message written elsewhere on this device (a file still uploading) before it is sent. */
  const hold = useCallback((p: Pending) => setPending((all) => [...all.filter((x) => x.cid !== p.cid), p]), [])
  const drop = useCallback((cid: string) => setPending((all) => all.filter((x) => x.cid !== cid)), [])

  const react = useCallback(
    async (id: string, emoji: string) => {
      // Shown at once on the message; the poll brings the stored one.
      setItems((all) => all.map((x) => (x.id === id ? { ...x, reactions: [...(x.reactions ?? []).filter((r) => r.from !== 'me'), ...(emoji ? [{ emoji, from: 'me' }] : [])] } : x)))
      try {
        await api('/chat/react', { id, emoji, ...(q ? { thread } : {}) })
        etag.current = undefined
      } catch {
        /* the next poll puts it back as stored */
      }
    },
    [q, thread],
  )

  /** Changes a message as shown here at once (a star), ahead of the poll. */
  const patch = useCallback((id: string, change: Partial<ChatItem>) => setItems((all) => all.map((x) => (x.id === id ? { ...x, ...change } : x))), [])
  /** Takes messages out of what is shown (deleted from this person's Chat). */
  const remove = useCallback((ids: string[]) => setItems((all) => all.filter((x) => !ids.includes(x.id))), [])

  return { items, more, busy, loaded, error, pending, info, loadOlder, send, retry, react, hold, drop, deliver, patch, remove, refresh: poll }
}

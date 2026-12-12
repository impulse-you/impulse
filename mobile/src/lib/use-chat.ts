// The conversation on screen, by the web client's rules (web/src/lib/use-chat.ts): asked for when it opens, when
// the live stream says this chat changed or has just connected, and when the app comes back to the front (an
// unchanged answer is a 304 and costs almost nothing). While the stream cannot connect it is asked for every 10 s
// instead. Older pages load on scrolling up, and messages written here are shown at once and replaced by the stored
// copy when it arrives. The server learns the chat is open from the asking and from the stream, and that it was
// put away from /api/chat/away, so a message then needs a notification.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import * as Crypto from 'expo-crypto'
import { merge, type ChatItem } from '@shared/chat'
import type { Pending } from '../chat/status'
import { api, ApiError, headers, OFFLINE } from './api'
import { API } from './config'
import { liveLooking, onLive, SLOW_CHAT_MS, startLive, useLiveState } from './live'
import { kept, PERSON } from './store'

export interface ThreadInfo { title: string; picture?: string; isGroup?: boolean; members?: Array<{ id: string; name: string }>; invite?: string }

/** How many of a chat's newest messages are kept on the phone, to show at once when it opens. */
const KEEP = 60
const cacheKey = (thread: string) => `${PERSON}chat:${thread}`
const unsentKey = (thread: string) => `${PERSON}unsent:${thread}`
interface Cached { items: ChatItem[]; more: boolean; info?: ThreadInfo }

/** Tells the server the chat was put away, so the next message is sent as a notification. */
/** Puts up what a message needs, saying how far it has got, and gives what the server is then sent. */
export type Work = (progress: (done: number) => void) => Promise<Record<string, unknown>>

export const sayAway = () => void api('/chat/away', {}).catch(() => undefined)

/**
 * One conversation: a chat (the person's own with Impulse, or a group's), or one thread of their own chat (`topic`).
 * `onTopic` hears the thread a reply started, once the server has made it, so the screen can open it.
 */
export function useChat(thread: string, topic?: string, onTopic?: (id: string) => void, draft?: { on: string; root?: ChatItem | undefined }) {
  // A thread not made yet (`draft`) shows the message it starts on, asks the server for nothing, and its first message
  // asks the server to make it on that message. `onTopic` then hears the thread's id.
  const [items, setItems] = useState<ChatItem[]>(() => (draft?.root ? [draft.root] : []))
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(!!draft)
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState<Pending[]>([])
  const [info, setInfo] = useState<ThreadInfo>()
  const etag = useRef<string | undefined>(undefined)
  const moreRef = useRef(more)
  moreRef.current = more
  const loadingOlder = useRef(false)
  const first = useRef(true)
  const inGroup = thread !== 'impulse'
  const q = [inGroup ? `thread=${encodeURIComponent(thread)}` : '', topic ? `topic=${encodeURIComponent(topic)}` : ''].filter(Boolean).join('&')
  // A thread is kept on the phone apart from the chat it is in.
  const key = topic ? `${thread}:${topic}` : draft ? `${thread}:new:${draft.on}` : thread
  const startOn = !topic ? draft?.on : undefined
  const heard = useRef(onTopic)
  heard.current = onTopic
  // Replies written on this screen: only one of those opens its thread. One kept from before and sent again when the
  // chat opens (the screen was left before its answer came) must not pull the person back into a thread they closed.
  const written = useRef(new Set<string>())

  const poll = useCallback(async () => {
    // A thread not made yet has nothing on the server to ask for.
    if (startOn) return
    try {
      const r = await fetch(`${API}/api/chat${q ? `?${q}` : ''}`, { headers: headers(etag.current ? { 'if-none-match': etag.current } : {}) })
      if (r.status === 304) return
      const data = (await r.json().catch(() => ({}))) as { items?: ChatItem[]; more?: boolean; busy?: boolean; error?: string; info?: ThreadInfo }
      if (!r.ok) throw new ApiError(String(data.error ?? 'Something went wrong.'), r.status, data)
      etag.current = r.headers.get('etag') ?? undefined
      const got = data.items ?? []
      setItems((old) => {
        // The newest page replaces what was there from its oldest item on; older pages already loaded stay.
        const from = got[0]?.at
        const before = from && old.length ? old.filter((x) => x.at < from) : got.length ? [] : old
        const all = merge(before, got)
        void kept.set(cacheKey(key), { items: all.slice(-KEEP), more: first.current ? !!data.more : moreRef.current || all.length > KEEP, ...(data.info ? { info: data.info } : {}) } satisfies Cached)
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
      // "Not signed in" signs the app out through the one place every call does (lib/api.ts).
      if (e instanceof ApiError && e.status === 401) void api('/me').catch(() => undefined)
      setError(e instanceof ApiError ? e.message : OFFLINE)
    }
  }, [q, key, startOn])

  // One answer at a time: news that arrives while one is on its way asks once more after it, since that answer may
  // have been made before the change.
  const asking = useRef<Promise<void> | undefined>(undefined)
  const again = useRef(false)
  const refresh = useCallback(async (): Promise<void> => {
    if (asking.current) {
      again.current = true
      return asking.current
    }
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

  // What the phone already holds of this chat is shown at once; the server's answer follows behind it. What was
  // written and not yet stored is sent again once, with the same id: the server stores an id once.
  const deliverRef = useRef<(p: Pending) => Promise<void>>(async () => undefined)
  useEffect(() => {
    let live = true
    void (async () => {
      const [c, unsent] = await Promise.all([kept.get<Cached>(cacheKey(key)), kept.get<Pending[]>(unsentKey(key))])
      if (!live) return
      if (c && first.current) {
        setItems((now) => (now.length ? now : c.items))
        setMore((now) => now || c.more)
        if (c.info) setInfo((now) => now ?? c.info)
        setLoaded(true)
      }
      const waiting = Array.isArray(unsent) ? unsent.filter((p) => typeof p?.cid === 'string' && p.body?.id === p.cid).map((p) => ({ ...p, failed: false })) : []
      if (waiting.length) {
        setPending((now) => [...waiting.filter((w) => !now.some((n) => n.cid === w.cid)), ...now])
        for (const p of waiting) void deliverRef.current(p)
      }
    })()
    return () => {
      live = false
    }
  }, [key])

  // The app's stream, saying a conversation is on screen while this one is.
  useEffect(() => {
    const stop = startLive()
    const away = liveLooking()
    return () => {
      away()
      stop()
    }
  }, [])
  useEffect(() => onLive((e) => {
    if (e.t === 'ready' || ((e.t === 'thread' || e.t === 'typing') && e.id === thread)) void refresh().catch(() => undefined)
  }), [thread, refresh])

  // Ask now, and again when the app comes back to the front; say so when it is put away.
  useEffect(() => {
    void refresh().catch(() => undefined)
    const sub = AppState.addEventListener('change', (now) => {
      if (now === 'active') void refresh().catch(() => undefined)
      else sayAway()
    })
    return () => {
      sub.remove()
      sayAway()
    }
  }, [refresh])

  // While the stream is down, ask every few seconds instead, as long as the app is in front.
  const down = useLiveState() === 'down'
  useEffect(() => {
    if (!down) return
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh().catch(() => undefined)
    }, SLOW_CHAT_MS)
    return () => clearInterval(timer)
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

  const deliver = useCallback(async (p: Pending) => {
    try {
      const r = await api<{ topic?: string }>('/chat/send', { ...p.body, ...(inGroup ? { thread } : {}), ...(topic ? { topic } : startOn ? { startTopic: startOn } : {}) })
      etag.current = undefined
      // The first message of a thread not made yet: the server made it, and the screen takes its id.
      if (r?.topic && startOn && written.current.delete(p.cid)) heard.current?.(r.topic)
      void refresh().catch(() => undefined)
    } catch (e) {
      // A message the server refused for good (too long, not allowed) is marked failed too: the person sees why.
      const refused = e instanceof ApiError && e.status > 0 && e.status < 500 && e.status !== 429 && e.status !== 401
      setPending((all) => all.map((x) => (x.cid === p.cid ? { ...x, failed: true, refused } : x)))
    }
  }, [refresh, inGroup, thread, topic, startOn])
  deliverRef.current = deliver

  // What is waiting is kept on the phone as it changes.
  const wrote = useRef(false)
  useEffect(() => {
    // Not before the kept ones were read, or an empty list would wipe them.
    if (!wrote.current && !pending.length) return
    wrote.current = true
    const ready = pending.filter((p) => p.body.id === p.cid && !p.refused).map(({ failed: _f, ...rest }) => rest)
    void (ready.length ? kept.set(unsentKey(key), ready) : kept.remove(unsentKey(key)))
  }, [key, pending])

  /** Shows a message at once and sends it. `body` carries what the server needs beyond the id. */
  const send = useCallback((p: Omit<Pending, 'cid' | 'at' | 'body'> & { body: Record<string, unknown>; cid?: string }) => {
    const cid = p.cid ?? Crypto.randomUUID()
    const one: Pending = { ...p, cid, at: new Date().toISOString(), body: { ...p.body, id: cid } }
    written.current.add(cid)
    setPending((all) => [...all, one])
    void deliver(one)
    return cid
  }, [deliver])

  /** What each message with something to put up first still has to do. Gone once it is up, or with the app. */
  const works = useRef(new Map<string, Work>())
  const work = useCallback(async (p: Pending) => {
    const todo = works.current.get(p.cid)
    if (!todo) return
    try {
      const body = await todo((progress) => setPending((all) => all.map((x) => (x.cid === p.cid ? { ...x, progress } : x))))
      works.current.delete(p.cid)
      const { progress: _p, ...rest } = p
      const ready: Pending = { ...rest, failed: false, body: { ...body, id: p.cid } }
      setPending((all) => all.map((x) => (x.cid === p.cid ? ready : x)))
      await deliverRef.current(ready)
    } catch {
      setPending((all) => all.map((x) => (x.cid === p.cid ? { ...x, failed: true } : x)))
    }
  }, [])

  /**
   * Shows a message at once that has something to put up first (a voice note, photos, files), does that, then sends
   * it. Until its files are up it is not kept on the phone: the copies it points at may not outlive the app.
   */
  const sendWith = useCallback((p: Omit<Pending, 'cid' | 'at' | 'body'>, todo: Work) => {
    const cid = Crypto.randomUUID()
    const one: Pending = { ...p, cid, at: new Date().toISOString(), body: {}, progress: 0 }
    written.current.add(cid)
    works.current.set(cid, todo)
    setPending((all) => [...all, one])
    void work(one)
    return cid
  }, [work])

  const retry = useCallback((cid: string) => {
    const p = pending.find((x) => x.cid === cid)
    if (!p) return
    setPending((all) => all.map((x) => (x.cid === cid ? { ...x, failed: false, refused: false } : x)))
    // Its files never went up: they go up again, under the same id.
    if (works.current.has(cid)) return void work({ ...p, failed: false, refused: false })
    void deliver({ ...p, failed: false, refused: false })
  }, [pending, deliver, work])

  /** Takes a message that was never sent out of the list (the person gave up on it). */
  const drop = useCallback((cid: string) => {
    works.current.delete(cid)
    setPending((all) => all.filter((x) => x.cid !== cid))
  }, [])

  const react = useCallback(async (id: string, emoji: string) => {
    // Shown at once on the message; the next answer brings the stored one.
    setItems((all) => all.map((x) => (x.id === id ? { ...x, reactions: [...(x.reactions ?? []).filter((r) => r.from !== 'me'), ...(emoji ? [{ emoji, from: 'me' }] : [])] } : x)))
    try {
      await api('/chat/react', { id, emoji, ...(inGroup ? { thread } : {}) })
      etag.current = undefined
    } catch {
      /* the next answer puts it back as stored */
    }
  }, [inGroup, thread])

  return { items, more, busy, loaded, error, pending, info, loadOlder, send, sendWith, retry, drop, react, refresh }
}

// Each chat's recent messages kept on the phone, as WhatsApp keeps them, so a chat opens already drawn and
// what is new arrives behind it, instead of opening on grey bars until the server answers. Kept in memory
// for this visit and on the device for the next one (the last 60 messages of each chat), and wiped on sign out.
// The chats on the list are fetched in the background so even the first tap opens a drawn chat.
import type { ChatItem } from '@/lib/chat'
import { warmItems } from '@/lib/warm'

/** A chat's name, picture and members, as GET /api/chat sends them with its messages. */
export interface ThreadInfo { title: string; picture?: string; members?: Array<{ id: string; name: string }>; isGroup?: boolean; invite?: string }
export interface Cached { items: ChatItem[]; more: boolean; info?: ThreadInfo; at: number }

const PREFIX = 'impulse:chat-cache:'
const KEEP = 60
const mem = new Map<string, Cached>()

/** What this phone holds of a chat, or nothing. */
export function readCache(thread: string): Cached | undefined {
  const m = mem.get(thread)
  if (m) return m
  try {
    const raw = localStorage.getItem(PREFIX + thread)
    if (!raw) return undefined
    const c = JSON.parse(raw) as Cached
    if (!Array.isArray(c.items)) return undefined
    mem.set(thread, c)
    warmItems(c.items)
    return c
  } catch {
    return undefined
  }
}

/** Keeps what the server just sent for a chat (only stored messages, never ones still being sent). */
export function writeCache(thread: string, c: Omit<Cached, 'at'>): void {
  const items = c.items.filter((i) => !i.id.startsWith('p:'))
  const kept: Cached = { ...c, items, at: Date.now() }
  mem.set(thread, kept)
  warmItems(items)
  try {
    // The device keeps the newest messages only; older pages load from the server as the chat is scrolled up.
    localStorage.setItem(PREFIX + thread, JSON.stringify({ ...kept, items: items.slice(-KEEP), more: c.more || items.length > KEEP }))
  } catch {
    /* kept for this visit only */
  }
}

/** Forgets every chat kept on this phone (signing out). */
export function clearCaches(): void {
  mem.clear()
  try {
    // Unsent drafts go too, and the message a reply was being written to: the next person to sign in on this browser
    // must not see them, or send a reply to a message that is not theirs (review of PR #243).
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX) || k.startsWith('impulse:draft:')) localStorage.removeItem(k)
    for (const k of Object.keys(sessionStorage)) if (k.startsWith('impulse:chat-reply:')) sessionStorage.removeItem(k)
  } catch {
    /* nothing kept */
  }
}

const asking = new Set<string>()
/** Fetches a chat ahead of being opened, unless it was fetched in the last half minute. */
export function prefetch(thread: string): void {
  const c = mem.get(thread)
  if ((c && Date.now() - c.at < 30_000) || asking.has(thread)) return
  asking.add(thread)
  const q = thread === 'impulse' ? '' : `?thread=${encodeURIComponent(thread)}`
  void fetch(`/api/chat${q}`, { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : undefined))
    .then((d: { items?: ChatItem[]; more?: boolean; info?: ThreadInfo } | undefined) => {
      if (d?.items) writeCache(thread, { items: d.items, more: !!d.more, ...(d.info ? { info: d.info } : {}) })
    })
    .catch(() => {})
    .finally(() => asking.delete(thread))
}

/*
 * The chat list as last seen, so it is drawn at once on opening the app, as WhatsApp's is. The app opens on a
 * chat with this list beneath it, and an iPhone's swipe back shows the list as last drawn: it has to be drawn
 * with its chats first (main.tsx). Kept with the chats above, so signing out wipes it too.
 */
const LIST = PREFIX + '~list'
export function readListCache<T>(): T | undefined {
  try {
    const raw = localStorage.getItem(LIST)
    return raw ? (JSON.parse(raw) as T) : undefined
  } catch {
    return undefined
  }
}
export function writeListCache(v: unknown): void {
  try {
    localStorage.setItem(LIST, JSON.stringify(v))
  } catch {
    /* full: drawn from the server instead */
  }
}

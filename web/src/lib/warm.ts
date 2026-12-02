// Pictures in a chat kept decoded in memory, as WhatsApp keeps them, so a chat opened again draws its link cards
// and photos in the first frame instead of an empty box for a frame while the phone decodes them. The chats on
// the list are warmed when they are fetched ahead (lib/chat-cache.ts); at most the 80 most recent pictures are held.
import type { ChatItem } from '@/lib/chat'

const KEEP = 80
const held = new Map<string, HTMLImageElement>()
const ready = new Set<string>()

/** Starts fetching and decoding a picture, once. */
export function warm(url: string | undefined): void {
  if (!url || typeof Image === 'undefined') return
  const had = held.get(url)
  if (had) {
    held.delete(url)
    held.set(url, had)
    return
  }
  const img = new Image()
  img.decoding = 'async'
  img.src = url
  held.set(url, img)
  void img
    .decode()
    .then(() => ready.add(url))
    .catch(() => {})
  while (held.size > KEEP) {
    const old = held.keys().next().value as string
    held.delete(old)
    ready.delete(old)
  }
}

/** Whether a picture is decoded already, so it can be drawn at once (no lazy loading, no waiting to decode). */
export const isWarm = (url: string | undefined): boolean => !!url && ready.has(url)

/** Warms the pictures of a chat's newest messages: link cards, photos and video posters. */
export function warmItems(items: ChatItem[]): void {
  for (const i of items.slice(-24)) {
    warm(i.preview?.image ?? undefined)
    for (const f of i.files ?? []) {
      if (f.poster) warm(f.poster)
      else if (f.mime?.startsWith('image/')) warm(f.url)
    }
  }
}

// Passing messages on to another app (WhatsApp, Messages, Telegram, mail), from "Forward to" (the owner, 2026-12-05).
// Where the device has a share sheet (phones, and browsers on Windows and Mac) it opens with the text and the files
// themselves; elsewhere (Linux, Firefox) the text goes to WhatsApp, Telegram or mail by their own share links.
import { useEffect, useState } from 'react'
import type { ChatItem } from '@/lib/chat'

export const canShareOut = (): boolean => typeof navigator !== 'undefined' && typeof navigator.share === 'function'

/** The messages as plain text, in the order given, a blank line between them. A place goes as its name and a map link. */
export function textOf(items: ChatItem[]): string {
  return items
    .map((i) => {
      if (i.kind === 'location' && i.location) {
        const l = i.location
        return [l.label, l.address, `https://maps.google.com/?q=${l.lat},${l.lon}`].filter(Boolean).join('\n')
      }
      return i.kind === 'voice' ? '' : i.text.trim()
    })
    .filter(Boolean)
    .join('\n\n')
}

const nameOf = (f: { name?: string; mime: string }, n: number) => f.name ?? `impulse-${n + 1}.${(f.mime.split('/')[1] ?? 'bin').split(/[;+]/)[0]!.replace('jpeg', 'jpg')}`

/** Fetched as Forward opens only up to this much, and no video: more is fetched on the person's own tap (below). */
const AHEAD = 15 * 1024 * 1024

/**
 * What the share sheet will carry, made ready before the tap that shares it: a phone opens its share sheet only from
 * the tap itself, and a download in between (as the photos and files need) loses the tap on an iPhone. Small files are
 * fetched as Forward opens; a video or more than 15 MB is fetched only once the person taps to share, and a second tap
 * shares it (review of PR #243: forwarding six videos to a chat downloaded them all first).
 */
export function useShareOut(items: ChatItem[]): { text: string; ready: boolean; empty: boolean; later: boolean; tapped: boolean; prepare: () => void; share: () => Promise<boolean> } {
  const text = textOf(items)
  const want = items.flatMap((i) => [...(i.files ?? []), ...(i.audio ? [i.audio] : [])])
  const later = want.some((f) => f.mime.startsWith('video/')) || want.reduce((n, f) => n + (f.size ?? 0), 0) > AHEAD
  const [asked, setAsked] = useState(false)
  const [files, setFiles] = useState<File[] | undefined>(want.length ? undefined : [])
  const key = want.map((f) => f.url).join(' ')
  useEffect(() => {
    if (!want.length || !canShareOut() || (later && !asked)) return
    let live = true
    void Promise.all(
      want.map(async (f, n) => {
        const r = await fetch(f.url)
        // A refused or missing file answers with a page of its own (a 403, a 404), never to be passed on as the photo:
        // the text goes alone.
        if (!r.ok) throw new Error(`${r.status}`)
        return new File([await r.blob()], nameOf(f, n), { type: f.mime })
      }),
    )
      .then((got) => live && setFiles(typeof navigator.canShare !== 'function' || navigator.canShare({ files: got }) ? got : []))
      .catch(() => live && setFiles([]))
    return () => {
      live = false
    }
  }, [key, asked]) // eslint-disable-line react-hooks/exhaustive-deps
  const ready = files !== undefined
  return {
    text,
    ready,
    // Nothing to pass on: no text, and its files could not be had or this device cannot share them.
    empty: ready && !text && !files.length,
    // Waiting for the person's tap before fetching (`prepare` starts it), or fetched on that tap: the next one shares.
    later: later && !asked,
    tapped: later && asked,
    prepare: () => setAsked(true),
    share: async () => {
      try {
        await navigator.share({ ...(text ? { text } : {}), ...(files?.length ? { files } : {}) })
        return true
      } catch {
        return false
      }
    },
  }
}

/** Without a share sheet: the text, ready in another app's own compose screen. */
export const shareLinks = (text: string): Array<{ name: string; href: string }> => [
  { name: 'WhatsApp', href: `https://wa.me/?text=${encodeURIComponent(text)}` },
  { name: 'Telegram', href: `https://t.me/share/url?url=${encodeURIComponent(text)}` },
  { name: 'Email', href: `mailto:?body=${encodeURIComponent(text)}` },
]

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

/**
 * What the share sheet will carry, made ready as soon as the sheet with the button opens: a phone opens its share sheet
 * only from the tap itself, and a download in between (as the photos and files need) loses the tap on an iPhone.
 */
export function useShareOut(items: ChatItem[]): { text: string; ready: boolean; empty: boolean; share: () => Promise<boolean> } {
  const text = textOf(items)
  const want = items.flatMap((i) => [...(i.files ?? []), ...(i.audio ? [i.audio] : [])])
  const [files, setFiles] = useState<File[] | undefined>(want.length ? undefined : [])
  const key = want.map((f) => f.url).join(' ')
  useEffect(() => {
    if (!want.length || !canShareOut()) return
    let live = true
    void Promise.all(want.map(async (f, n) => new File([await (await fetch(f.url)).blob()], nameOf(f, n), { type: f.mime })))
      .then((got) => live && setFiles(typeof navigator.canShare !== 'function' || navigator.canShare({ files: got }) ? got : []))
      .catch(() => live && setFiles([]))
    return () => {
      live = false
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const ready = files !== undefined
  return {
    text,
    ready,
    // Nothing to pass on: no text, and its files could not be had or this device cannot share them.
    empty: ready && !text && !files.length,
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

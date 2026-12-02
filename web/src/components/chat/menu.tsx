// Press and hold on a message, as WhatsApp answers it on a phone: everything else dims and blurs, the message
// itself lifts and stays sharp, a pill of reactions pops in above it and a menu opens below (Reply, Copy,
// Save, Share, Info). A tap anywhere else puts it all back.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Copy, Download, Info, Plus, Reply, Share2 } from 'lucide-react'
import type { ChatItem } from '@/lib/chat'
import { hapticTap } from '@/lib/haptics'
import { cn } from '@/lib/utils'

export const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏']
const MORE = ['👎', '🔥', '🎉', '👏', '💯', '😍', '🤔', '😡', '✅', '❌', '🙌', '👀', '🥳', '😅', '🤝', '💪', '😊', '😭']

export interface MenuTarget {
  item: ChatItem
  /** The message's bubble on screen: it is shown lifted, in the same place where there is room. */
  el: HTMLElement
}

export function MessageMenu({ target, mine, onReact, onReply, onInfo, onClose }: { target: MenuTarget; mine: boolean; onReact: (emoji: string) => void; onReply: () => void; onInfo: () => void; onClose: () => void }) {
  const { item, el } = target
  const holder = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // The finger that opened it is still down: its lifting (and the phone's own long-press) must not close it.
  const opened = useRef(performance.now())
  const [more, setMore] = useState(false)
  const [shown, setShown] = useState(false)
  const [place, setPlace] = useState<{ top: number; left: number; width: number; height: number; scale: number }>()
  const current = item.reactions?.find((r) => r.from === 'me')?.emoji
  const file = item.files?.[0] ?? item.audio

  // The lifted copy of the message: where it was, moved only as far as the reactions and the menu need.
  useLayoutEffect(() => {
    const r = el.getBoundingClientRect()
    const vh = window.visualViewport?.height ?? window.innerHeight
    const top0 = (window.visualViewport?.offsetTop ?? 0) + 8
    // Room above for the reactions pill, clear of the status bar where the app has the whole screen.
    const above = 60 + (window.matchMedia('(display-mode: standalone)').matches ? 54 : 12)
    const menuH = (menu.current?.offsetHeight ?? 220) + (item.reactions?.length ? 26 : 10)
    const room = vh - above - menuH - 12
    // A message taller than the room left is shown smaller, as WhatsApp shrinks a long one.
    const scale = r.height > room ? Math.max(0.35, room / r.height) : 1
    const height = r.height * scale
    const top = Math.max(top0 + above, Math.min(r.top, vh - menuH - height - 12))
    setPlace({ top, left: r.left, width: r.width, height, scale })
  }, [el, more])
  // Once its place is known, the copy goes in and the original steps out of sight until the menu closes.
  useLayoutEffect(() => {
    if (!place || !holder.current) return
    const copy = el.cloneNode(true) as HTMLElement
    copy.removeAttribute('id')
    copy.style.transform = place.scale === 1 ? '' : `scale(${place.scale})`
    copy.style.transformOrigin = mine ? 'top right' : 'top left'
    copy.style.width = `${place.width}px`
    copy.style.maxWidth = 'none'
    copy.style.pointerEvents = 'none'
    copy.style.visibility = 'visible'
    holder.current.replaceChildren(copy)
    el.style.visibility = 'hidden'
    const raf = requestAnimationFrame(() => setShown(true))
    return () => {
      cancelAnimationFrame(raf)
      el.style.visibility = ''
    }
  }, [place, el, mine])

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const share = async () => {
    try {
      if (file && navigator.canShare) {
        const blob = await (await fetch(file.url)).blob()
        const f = new File([blob], file.name ?? `impulse.${(file.mime.split('/')[1] ?? 'bin').replace('jpeg', 'jpg')}`, { type: file.mime })
        if (navigator.canShare({ files: [f] })) await navigator.share({ files: [f] })
      } else if (navigator.share) await navigator.share({ text: item.text })
    } catch {
      /* closed */
    }
    onClose()
  }
  const row = 'flex w-full items-center justify-between gap-6 px-4 py-3 text-left text-[16px] active:bg-black/5'
  const side = mine ? { right: Math.max(8, window.innerWidth - (place ? place.left + place.width : 0)) } : { left: Math.max(8, place?.left ?? 8) }
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Message actions" onClick={() => (performance.now() - opened.current > 450 ? onClose() : undefined)} onContextMenu={(e) => e.preventDefault()}>
      <div className={cn('absolute inset-0 bg-black/25 backdrop-blur-md transition-opacity duration-200', shown ? 'opacity-100' : 'opacity-0')} />
      {place ? (
        <>
          <div
            className={cn('absolute flex max-w-[calc(100vw-16px)] flex-wrap items-center gap-0.5 rounded-[28px] bg-white px-2 py-1.5 shadow-xl transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.2,0.9,0.3,1.2)]', shown ? 'scale-100 opacity-100' : 'scale-50 opacity-0', mine ? 'origin-bottom-right' : 'origin-bottom-left')}
            style={{ bottom: `calc(100% - ${place.top - 8}px)`, ...side }}
            onClick={(e) => e.stopPropagation()}
          >
            {(more ? [...QUICK, ...MORE] : QUICK).map((e, n) => (
              <button
                key={e}
                ref={hapticTap}
                type="button"
                onClick={() => onReact(current === e ? '' : e)}
                className={cn('flex size-10 items-center justify-center rounded-full text-[26px] transition-transform active:scale-125', current === e ? 'bg-black/10' : '')}
                style={shown ? { animation: `wa-pop 260ms ${Math.min(n, 6) * 22}ms cubic-bezier(0.2, 0.9, 0.3, 1.4) both` } : undefined}
                aria-label={current === e ? `Remove ${e}` : `React ${e}`}
              >
                {e}
              </button>
            ))}
            {more ? null : (
              <button type="button" onClick={() => setMore(true)} className="flex size-9 items-center justify-center rounded-full bg-black/5 text-[#54656f]" aria-label="More reactions">
                <Plus className="size-5" />
              </button>
            )}
          </div>
          <div ref={holder} className="absolute" style={{ top: place.top, left: place.left, width: place.width, height: place.height }} />
          <div
            ref={menu}
            className={cn('absolute w-60 divide-y divide-black/10 overflow-hidden rounded-2xl bg-white/95 shadow-xl backdrop-blur transition-[transform,opacity] duration-200 ease-out', shown ? 'scale-100 opacity-100' : 'scale-90 opacity-0', mine ? 'origin-top-right' : 'origin-top-left')}
            style={{ top: place.top + place.height + (item.reactions?.length ? 24 : 8), ...side }}
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" className={row} onClick={onReply}>
              Reply <Reply className="size-5 text-[#54656f]" aria-hidden />
            </button>
            {item.text ? (
              <button type="button" className={row} onClick={() => void navigator.clipboard?.writeText(item.text).finally(onClose)}>
                Copy <Copy className="size-5 text-[#54656f]" aria-hidden />
              </button>
            ) : null}
            {file ? (
              <a className={row} href={file.url} download={file.name ?? ''} target="_blank" rel="noopener noreferrer" onClick={onClose}>
                Save <Download className="size-5 text-[#54656f]" aria-hidden />
              </a>
            ) : null}
            {typeof navigator.share === 'function' ? (
              <button type="button" className={row} onClick={() => void share()}>
                Share <Share2 className="size-5 text-[#54656f]" aria-hidden />
              </button>
            ) : null}
            {mine ? (
              <button type="button" className={row} onClick={onInfo}>
                Info <Info className="size-5 text-[#54656f]" aria-hidden />
              </button>
            ) : null}
          </div>
        </>
      ) : (
        // Measured once before it is placed.
        <div ref={menu} className="invisible absolute w-60">
          <div className="h-[46px]" />
          {item.text ? <div className="h-[46px]" /> : null}
          {file ? <div className="h-[46px]" /> : null}
          {typeof navigator.share === 'function' ? <div className="h-[46px]" /> : null}
          {mine ? <div className="h-[46px]" /> : null}
        </div>
      )}
    </div>
  )
}

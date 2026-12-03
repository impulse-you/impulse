// Press and hold on a message, as WhatsApp answers it on a phone: everything else dims and blurs, the message
// itself lifts and stays sharp, a pill of reactions pops in above it and a menu opens below (Reply, Forward,
// Copy, Star, Save, Share, Info, Delete). A tap anywhere else puts it all back.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleEllipsis, Copy, Download, Forward, Info, Plus, Reply, Share2, Star, StarOff, Trash2 } from 'lucide-react'
import { look } from '@/lib/look'
import type { ChatItem } from '@/lib/chat'
import { hapticTap } from '@/lib/haptics'
import { cn } from '@/lib/utils'

export const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏']
/** On an iPhone WhatsApp's bar holds seven, the seventh partly under the "+" (the owner's screenshots). */
const QUICK_IOS = [...QUICK, '👏']
/**
 * WhatsApp's press menu on an iPhone, measured from the owner's screenshots at 3x (2026-12-03), in points: the
 * reactions in a glass pill 335 x 54.67, 7.6 above the message; the message enlarged 3.6%; the menu 247.33 wide,
 * 11.3 below it, rows 40.33 apart (icon centred 34 in, label at 58.33, 17 pt), a hairline before "More...".
 */
const IOS = { bar: 335, barH: 54.67, barGap: 7.6, grow: 1.036, menuW: 247.33, menuGap: 11.3, row: 40.33, padTop: 5.4, padBottom: 9, rule: 19.6, above: 29.2, below: 35 }
const MORE = ['👎', '🔥', '🎉', '👏', '💯', '😍', '🤔', '😡', '✅', '❌', '🙌', '👀', '🥳', '😅', '🤝', '💪', '😊', '😭']

export interface MenuTarget {
  item: ChatItem
  /** The message's bubble on screen: it is shown lifted, in the same place where there is room. */
  el: HTMLElement
}

export function MessageMenu({ target, mine, onReact, onReply, onForward, onStar, onDelete, onInfo, onClose }: { target: MenuTarget; mine: boolean; onReact: (emoji: string) => void; onReply: () => void; onForward: () => void; onStar: (on: boolean) => void; onDelete: () => void; onInfo: () => void; onClose: () => void }) {
  const { item, el } = target
  const holder = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // The finger that opened it is still down: its lifting (and the phone's own long-press) must not close it.
  const opened = useRef(performance.now())
  const [more, setMore] = useState(false)
  const [extra, setExtra] = useState(false)
  const ios = look() === 'ios'
  const [place, setPlace] = useState<{ top: number; left: number; width: number; height: number; scale: number }>()
  const current = item.reactions?.find((r) => r.from === 'me')?.emoji
  const file = item.files?.[0] ?? item.audio

  // The lifted copy of the message: where it was, moved only as far as the reactions and the menu need.
  useLayoutEffect(() => {
    const r = el.getBoundingClientRect()
    const vh = window.visualViewport?.height ?? window.innerHeight
    if (ios) {
      // As WhatsApp: reactions above, the menu below, the message enlarged and moved only as far as they need.
      const rows = 3 + (item.text ? 1 : 0) + (mine ? 1 : 0) + 1
      const menuH = extra ? IOS.padTop + IOS.row * 3 + IOS.padBottom : IOS.padTop + rows * IOS.row + IOS.rule + IOS.row + IOS.padBottom
      const top0 = (window.visualViewport?.offsetTop ?? 0) + IOS.above + IOS.barH + IOS.barGap
      const room = vh - top0 - IOS.menuGap - menuH - IOS.below
      const scale = r.height * IOS.grow > room ? Math.max(0.35, room / r.height) : IOS.grow
      const width = r.width * scale
      const height = r.height * scale
      const top = Math.max(top0, Math.min(r.top, vh - IOS.below - menuH - IOS.menuGap - height))
      setPlace({ top, left: mine ? r.right - width : r.left, width, height, scale })
      return
    }
    const top0 = (window.visualViewport?.offsetTop ?? 0) + 8
    // Room above for the reactions pill, clear of the status bar where the app has the whole screen.
    const above = 60 + (window.matchMedia('(display-mode: standalone)').matches ? 54 : 12)
    const menuH = (menu.current?.offsetHeight ?? 330) + (item.reactions?.length ? 26 : 10)
    const room = vh - above - menuH - 12
    // A message taller than the room left is shown smaller, as WhatsApp shrinks a long one.
    const scale = r.height > room ? Math.max(0.35, room / r.height) : 1
    const height = r.height * scale
    const top = Math.max(top0 + above, Math.min(r.top, vh - menuH - height - 16))
    setPlace({ top, left: r.left, width: r.width, height, scale })
  }, [el, more, extra, ios, mine, item.text])
  // Once its place is known, the copy goes in and the original steps out of sight until the menu closes.
  useLayoutEffect(() => {
    if (!place || !holder.current) return
    const copy = el.cloneNode(true) as HTMLElement
    copy.removeAttribute('id')
    copy.style.transform = place.scale === 1 ? '' : `scale(${place.scale})`
    copy.style.transformOrigin = mine ? 'top right' : 'top left'
    copy.style.width = `${place.width / (ios ? place.scale : 1)}px`
    // WhatsApp lifts the message without its reactions.
    if (ios) copy.querySelectorAll('[aria-label^="Reactions"]').forEach((n) => n.remove())
    copy.style.maxWidth = 'none'
    copy.style.pointerEvents = 'none'
    copy.style.visibility = 'visible'
    holder.current.replaceChildren(copy)
    el.style.visibility = 'hidden'
    return () => {
      el.style.visibility = ''
    }
  }, [place, el, mine, ios])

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
  const row = 'flex w-full items-center justify-between gap-6 px-4 py-3 text-left text-[16px] active:bg-[var(--chat-press)]'
  const side = mine ? { right: Math.max(8, window.innerWidth - (place ? place.left + place.width : 0)) } : { left: Math.max(8, place?.left ?? 8) }
  if (ios) {
    const edge = mine ? { right: Math.max(8, window.innerWidth - (place ? place.left + place.width : 0)) } : { left: Math.max(8, place?.left ?? 8) }
    const line = 'flex h-[40.33px] w-full items-center gap-[12.2px] pl-[22.1px] pr-4 text-left text-[17px] text-[var(--chat-ink)] active:bg-black/5'
    const icon = 'flex w-6 shrink-0 justify-center [&>svg]:size-[22px]'
    return (
      <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Message actions" onClick={() => (performance.now() - opened.current > 450 ? onClose() : undefined)} onContextMenu={(e) => e.preventDefault()}>
        {/* WhatsApp dims the chat and leaves it sharp. */}
        <div className="absolute inset-0 bg-[var(--chat-menu-dim)]" style={{ animation: 'chat-fade 180ms ease-out both' }} />
        {place ? (
          <>
            <div
              className={cn('absolute max-w-[calc(100vw-16px)] overflow-hidden rounded-full bg-[var(--chat-menu-bar)] backdrop-blur-[24px] backdrop-saturate-150', more ? 'flex flex-wrap rounded-[28px] p-1.5' : 'h-[54.67px]', mine ? 'origin-bottom-right' : 'origin-bottom-left')}
              style={{ width: IOS.bar, bottom: `calc(100% - ${place.top - IOS.barGap}px)`, animation: 'chat-grow 220ms cubic-bezier(0.2, 0.9, 0.3, 1.2) both', ...edge }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={cn('flex items-center', more ? 'flex-wrap' : 'h-full pl-[3.8px]')}>
                {(more ? [...QUICK_IOS, ...MORE.filter((m) => !QUICK_IOS.includes(m))] : QUICK_IOS).map((e, n) => (
                  <button
                    key={e}
                    ref={hapticTap}
                    type="button"
                    onClick={() => onReact(current === e ? '' : e)}
                    className={cn('flex h-[42.8px] w-[42.8px] shrink-0 items-center justify-center rounded-full text-[30px] leading-none transition-transform active:scale-125', current === e ? 'bg-black/10' : '')}
                    style={{ animation: `chat-pop 260ms ${40 + Math.min(n, 6) * 22}ms cubic-bezier(0.2, 0.9, 0.3, 1.4) both` }}
                    aria-label={current === e ? `Remove ${e}` : `React ${e}`}
                  >
                    {e}
                  </button>
                ))}
              </div>
              {more ? null : (
                <button type="button" onClick={() => setMore(true)} className="absolute right-[9.8px] top-1/2 flex size-[35.8px] -translate-y-1/2 items-center justify-center rounded-full bg-[var(--chat-menu-plus)] text-[var(--chat-menu-plus-ink)]" aria-label="More reactions">
                  <Plus className="size-[22px]" strokeWidth={1.5} />
                </button>
              )}
            </div>
            <div ref={holder} className="absolute" style={{ top: place.top, left: place.left, width: place.width, height: place.height }} />
            <div
              className={cn('absolute overflow-hidden rounded-[19px] bg-[var(--chat-menu)] pb-[9px] pt-[5.4px] backdrop-blur-[24px] backdrop-saturate-150', mine ? 'origin-top-right' : 'origin-top-left')}
              style={{ width: IOS.menuW, top: place.top + place.height + IOS.menuGap, animation: 'chat-grow 200ms ease-out both', ...edge }}
              onClick={(e) => e.stopPropagation()}
            >
              {extra ? (
                <>
                  {file ? (
                    <a className={line} href={file.url} download={file.name ?? ''} target="_blank" rel="noopener noreferrer" onClick={onClose}>
                      <span className={icon}><Download strokeWidth={1.6} aria-hidden /></span> Save
                    </a>
                  ) : null}
                  {typeof navigator.share === 'function' ? (
                    <button type="button" className={line} onClick={() => void share()}>
                      <span className={icon}><Share2 strokeWidth={1.6} aria-hidden /></span> Share
                    </button>
                  ) : null}
                  <button type="button" className={line} onClick={() => setExtra(false)}>
                    <span className={icon}><CircleEllipsis strokeWidth={1.6} aria-hidden /></span> Back
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className={line} onClick={onReply}>
                    <span className={icon}><Reply strokeWidth={1.6} aria-hidden /></span> Reply
                  </button>
                  <button type="button" className={line} onClick={onForward}>
                    <span className={icon}><Forward strokeWidth={1.6} aria-hidden /></span> Forward
                  </button>
                  {item.text ? (
                    <button type="button" className={line} onClick={() => void navigator.clipboard?.writeText(item.text).finally(onClose)}>
                      <span className={icon}><Copy strokeWidth={1.6} aria-hidden /></span> Copy
                    </button>
                  ) : null}
                  {mine ? (
                    <button type="button" className={line} onClick={onInfo}>
                      <span className={icon}><Info strokeWidth={1.6} aria-hidden /></span> Info
                    </button>
                  ) : null}
                  <button type="button" className={line} onClick={() => onStar(!item.starred)}>
                    <span className={icon}>{item.starred ? <StarOff strokeWidth={1.6} aria-hidden /> : <Star strokeWidth={1.6} aria-hidden />}</span> {item.starred ? 'Unstar' : 'Star'}
                  </button>
                  <button type="button" className={cn(line, 'text-[var(--chat-menu-red)]')} onClick={onDelete}>
                    <span className={icon}><Trash2 strokeWidth={1.6} aria-hidden /></span> Delete
                  </button>
                  <div className="mx-[22.2px] my-[9.6px] h-[0.33px] bg-[var(--chat-menu-line)]" />
                  <button type="button" className={line} onClick={() => setExtra(true)}>
                    <span className={icon}><CircleEllipsis strokeWidth={1.6} aria-hidden /></span> More…
                  </button>
                </>
              )}
            </div>
          </>
        ) : null}
      </div>
    )
  }
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Message actions" onClick={() => (performance.now() - opened.current > 450 ? onClose() : undefined)} onContextMenu={(e) => e.preventDefault()}>
      {/* Each part comes in with an animation of its own that starts the moment it exists: nothing waits on a callback. */}
      <div className="absolute inset-0 bg-black/25 backdrop-blur-md" style={{ animation: 'chat-fade 180ms ease-out both' }} />
      {place ? (
        <>
          <div
            className={cn('absolute flex max-w-[calc(100vw-16px)] flex-wrap items-center gap-0.5 rounded-[28px] bg-[var(--chat-surface)] px-2 py-1.5 shadow-xl', mine ? 'origin-bottom-right' : 'origin-bottom-left')}
            style={{ bottom: `calc(100% - ${place.top - 8}px)`, animation: 'chat-grow 220ms cubic-bezier(0.2, 0.9, 0.3, 1.2) both', ...side }}
            onClick={(e) => e.stopPropagation()}
          >
            {(more ? [...QUICK, ...MORE] : QUICK).map((e, n) => (
              <button
                key={e}
                ref={hapticTap}
                type="button"
                onClick={() => onReact(current === e ? '' : e)}
                className={cn('flex size-10 items-center justify-center rounded-full text-[26px] transition-transform active:scale-125', current === e ? 'bg-[var(--chat-press-strong)]' : '')}
                style={{ animation: `chat-pop 260ms ${40 + Math.min(n, 6) * 22}ms cubic-bezier(0.2, 0.9, 0.3, 1.4) both` }}
                aria-label={current === e ? `Remove ${e}` : `React ${e}`}
              >
                {e}
              </button>
            ))}
            {more ? null : (
              <button type="button" onClick={() => setMore(true)} className="flex size-9 items-center justify-center rounded-full bg-[var(--chat-press)] text-[var(--chat-ink-soft)]" aria-label="More reactions">
                <Plus className="size-5" />
              </button>
            )}
          </div>
          <div ref={holder} className="absolute" style={{ top: place.top, left: place.left, width: place.width, height: place.height }} />
          <div
            ref={menu}
            className={cn('absolute w-60 divide-y divide-[var(--chat-line)] overflow-hidden rounded-2xl bg-[var(--chat-surface)] shadow-xl', mine ? 'origin-top-right' : 'origin-top-left')}
            style={{ top: place.top + place.height + (item.reactions?.length ? 24 : 8), animation: 'chat-grow 200ms ease-out both', ...side }}
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" className={row} onClick={onReply}>
              Reply <Reply className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />
            </button>
            <button type="button" className={row} onClick={onForward}>
              Forward <Forward className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />
            </button>
            {item.text ? (
              <button type="button" className={row} onClick={() => void navigator.clipboard?.writeText(item.text).finally(onClose)}>
                Copy <Copy className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />
              </button>
            ) : null}
            <button type="button" className={row} onClick={() => onStar(!item.starred)}>
              {item.starred ? 'Unstar' : 'Star'} {item.starred ? <StarOff className="size-5 text-[var(--chat-ink-soft)]" aria-hidden /> : <Star className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />}
            </button>
            {file ? (
              <a className={row} href={file.url} download={file.name ?? ''} target="_blank" rel="noopener noreferrer" onClick={onClose}>
                Save <Download className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />
              </a>
            ) : null}
            {typeof navigator.share === 'function' ? (
              <button type="button" className={row} onClick={() => void share()}>
                Share <Share2 className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />
              </button>
            ) : null}
            {mine ? (
              <button type="button" className={row} onClick={onInfo}>
                Info <Info className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />
              </button>
            ) : null}
            <button type="button" className={cn(row, 'text-[#ea0038]')} onClick={onDelete}>
              Delete <Trash2 className="size-5" aria-hidden />
            </button>
          </div>
        </>
      ) : (
        // Measured once before it is placed.
        <div ref={menu} className="invisible absolute w-60">
          <div className="h-[196px]" />
          {item.text ? <div className="h-[49px]" /> : null}
          {file ? <div className="h-[49px]" /> : null}
          {typeof navigator.share === 'function' ? <div className="h-[49px]" /> : null}
          {mine ? <div className="h-[49px]" /> : null}
        </div>
      )}
    </div>
  )
}

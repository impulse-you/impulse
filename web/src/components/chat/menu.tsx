// A message's reactions and actions. On a phone, as WhatsApp answers a press and hold: everything else dims, the
// message lifts, a row of reactions pops in above it and a list of actions opens below (each phone's items in its
// own order). On a computer, as WhatsApp Web's hover arrow and emoji button: a card beside the button that flips
// upward near the bottom of the screen and closes on Esc or a click outside (Campfire's popup_controller.js).
// Drawn in Impulse's look either way (issue #242).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CheckSquare, CircleEllipsis, Copy, Download, Forward, Info, Plus, Reply, Share2, Star, StarOff, Trash2 } from 'lucide-react'
import { habits } from '@/lib/habits'
import type { ChatItem } from '@/lib/chat'
import { hapticTap } from '@/lib/haptics'
import { cn } from '@/lib/utils'

export const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏']
/** On both phones WhatsApp's bar holds seven, the seventh partly under the "+" (the owner's screenshots). */
const QUICK_PHONE = [...QUICK, '👏']
/**
 * The width of each quick emoji on an iPhone: the first centred 25 in, as WhatsApp's, and all seven end 4 before the
 * "+" (9.8 from the bar's end, 35.8 across). WhatsApp's row scrolls, so its last one sits under the "+"; Impulse's never
 * does, on any platform, nor the circle behind the one chosen (the owner, 2026-12-05).
 */
const IOS_CELL = (335 - 4 - (9.8 + 35.8 + 4)) / 7
/**
 * WhatsApp's reactions on Android, measured from the owner's screenshots at 2.625 px/dp (2026-12-05): a pill 365 x 61,
 * the emoji 34 wide, the first centred 30.5 in, and a "+" 32.4 across, 13.9 from the end. Here all seven end before it.
 */
const AND = { bar: 365.3, barH: 61.3, pad: 8, plus: 32.4, plusEnd: 13.9, clear: 4 }
/**
 * WhatsApp's press menu on an iPhone, measured from the owner's screenshots at 3x (2026-12-03), in points: the
 * reactions in a glass pill 335 x 54.67, 7.6 above the message; the message enlarged 3.6%; the menu 247.33 wide,
 * 11.3 below it, rows 40.33 apart (icon centred 34 in, label at 58.33, 17 pt), a hairline before "More...". Its
 * paddings and the hairline's margins are the spacing scale's (pt-1, pb-2, my-2), and these numbers are those, as the
 * menu is placed before it is drawn (tests/design.test.ts holds them together).
 */
const IOS = { bar: 335, barH: 54.67, barGap: 7.6, grow: 1.036, menuW: 247.33, menuGap: 11.3, row: 40.33, padTop: 4, padBottom: 8, rule: 16.33, above: 29.2, below: 35 }
const MORE = ['👎', '🔥', '🎉', '👏', '💯', '😍', '🤔', '😡', '✅', '❌', '🙌', '👀', '🥳', '😅', '🤝', '💪', '😊', '😭']

export interface MenuTarget {
  item: ChatItem
  /** The message's bubble on screen: it is shown lifted, in the same place where there is room. */
  el: HTMLElement
  /**
   * On a computer the message does not lift: its arrow (or a right-click) opens the actions as a card, and its
   * emoji button opens the reactions, each beside `anchor` (WhatsApp Web's hover controls, issue #242).
   */
  mode?: 'actions' | 'react'
  anchor?: DOMRect
}

export function MessageMenu({ target, mine, onReact, onReply, onForward, onStar, onDelete, onInfo, onSelect, onClose }: { target: MenuTarget; mine: boolean; onReact: (emoji: string) => void; onReply: () => void; onForward: () => void; onStar: (on: boolean) => void; onDelete: () => void; onInfo: () => void; onSelect: () => void; onClose: () => void }) {
  const { item, el } = target
  const holder = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // The finger that opened it is still down: its lifting (and the phone's own long-press) must not close it.
  const opened = useRef(performance.now())
  const [more, setMore] = useState(false)
  const [extra, setExtra] = useState(false)
  const ios = habits() === 'ios'
  const [place, setPlace] = useState<{ top: number; left: number; width: number; height: number; scale: number; clipped?: boolean }>()
  const current = item.reactions?.find((r) => r.from === 'me')?.emoji
  const file = item.files?.[0] ?? item.audio
  // The reactions sit just above the message. All of them (after "+") are taller, and above a message near the top of
  // the screen they ran off it (the owner's recording, 2026-12-05): they then come down to stay on screen, in front.
  const bar = useRef<HTMLDivElement>(null)
  const [barTop, setBarTop] = useState<number>()
  useLayoutEffect(() => {
    if (!more || !place || !bar.current) return setBarTop(undefined)
    setBarTop(place.top - (ios ? IOS.barGap : 8) - bar.current.offsetHeight)
  }, [more, place, ios])
  const barAt = (gap: number) =>
    !place ? {} : barTop === undefined ? { bottom: `calc(100% - ${place.top - gap}px)` } : { top: `max(calc(env(safe-area-inset-top, 0px) + 8px), ${barTop}px)` }

  // The lifted copy of the message: where it was, moved only as far as the reactions and the menu need.
  useLayoutEffect(() => {
    if (target.mode) return
    // The app's label over a message ("On WhatsApp") sits inside its box: WhatsApp lifts the message alone, and the label
    // lifted with it sat over the dimmed messages behind (the owner, 2026-12-05). Placed by the message's own box.
    const full = el.getBoundingClientRect()
    const lab = el.querySelector<HTMLElement>(':scope > [data-chan]')
    const cut = lab ? ((lab.nextElementSibling as HTMLElement | null)?.getBoundingClientRect().top ?? full.top) - full.top : 0
    const r = { top: full.top + cut, left: full.left, right: full.right, width: full.width, height: full.height - cut }
    const vh = window.visualViewport?.height ?? window.innerHeight
    if (ios) {
      // As WhatsApp: reactions above, the menu below, the message enlarged and moved only as far as they need.
      // Reply, Forward, Star, Copy for text, Info (every message has it), Delete.
      const rows = 3 + (item.text ? 1 : 0) + 1 + 1
      const menuH = extra ? IOS.padTop + IOS.row * 4 + IOS.padBottom : IOS.padTop + rows * IOS.row + IOS.rule + IOS.row + IOS.padBottom
      const top0 = (window.visualViewport?.offsetTop ?? 0) + IOS.above + IOS.barH + IOS.barGap
      const room = vh - top0 - IOS.menuGap - menuH - IOS.below
      // A message taller than the room keeps its size and shows its top part, cut off where the room ends, as
      // WhatsApp does (the owner, 2026-12-04: shrunk to fit, a long one became very thin).
      const clipped = r.height * IOS.grow > room
      const scale = clipped ? 1 : IOS.grow
      const width = r.width * scale
      const height = clipped ? Math.max(80, room) : r.height * scale
      const top = Math.max(top0, Math.min(r.top, vh - IOS.below - menuH - IOS.menuGap - height))
      setPlace({ top, left: mine ? r.right - width : r.left, width, height, scale, clipped })
      return
    }
    const top0 = (window.visualViewport?.offsetTop ?? 0) + 8
    // Room above for the reactions pill, clear of the status bar where the app has the whole screen.
    const above = 60 + (window.matchMedia('(display-mode: standalone)').matches ? 54 : 12)
    const menuH = (menu.current?.offsetHeight ?? 330) + (item.reactions?.length ? 26 : 10)
    const room = vh - above - menuH - 12
    // A message taller than the room left keeps its size and shows its top part, as WhatsApp does.
    const clipped = r.height > room
    const height = clipped ? Math.max(80, room) : r.height
    const top = Math.max(top0 + above, Math.min(r.top, vh - menuH - height - 16))
    setPlace({ top, left: r.left, width: r.width, height, scale: 1, clipped })
  }, [el, more, extra, ios, mine, item.text, target.mode])
  // Once its place is known, the copy goes in and the original steps out of sight until the menu closes.
  useLayoutEffect(() => {
    if (!place || !holder.current) return
    const copy = el.cloneNode(true) as HTMLElement
    copy.removeAttribute('id')
    copy.style.transform = place.scale === 1 ? '' : `scale(${place.scale})`
    copy.style.transformOrigin = mine ? 'top right' : 'top left'
    copy.style.width = `${place.width / (ios ? place.scale : 1)}px`
    // WhatsApp lifts the message without its reactions, and Impulse's without the app's label over it.
    if (ios) copy.querySelectorAll('[aria-label^="Reactions"]').forEach((n) => n.remove())
    copy.querySelector(':scope > [data-chan]')?.remove()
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
  const row = 'flex w-full items-center justify-between gap-6 px-4 py-3 text-left text-body/[inherit] active:bg-[var(--chat-press)]'
  // On a narrower phone the pill narrows and its emoji close up, still all clear of the "+".
  const andBar = Math.min(AND.bar, window.innerWidth - 16)
  const andCell = (andBar - AND.pad - (AND.plusEnd + AND.plus + AND.clear)) / 7
  const side = mine ? { right: Math.max(8, window.innerWidth - (place ? place.left + place.width : 0)) } : { left: Math.max(8, place?.left ?? 8) }
  if (target.mode) return <DeskCard target={target} mine={mine} more={more} setMore={setMore} current={current} file={file} share={share} onReact={onReact} onReply={onReply} onForward={onForward} onStar={onStar} onDelete={onDelete} onInfo={onInfo} onSelect={onSelect} onClose={onClose} />
  if (ios) {
    const edge = mine ? { right: Math.max(8, window.innerWidth - (place ? place.left + place.width : 0)) } : { left: Math.max(8, place?.left ?? 8) }
    const line = 'flex h-[40.33px] w-full items-center gap-3 pl-6 pr-4 text-left text-body/[inherit] text-[var(--chat-ink)] active:bg-[var(--chat-press)]'
    const icon = 'flex w-6 shrink-0 justify-center [&>svg]:size-[22px]'
    return (
      <div className="fixed inset-0 z-50 select-none [-webkit-touch-callout:none]" role="dialog" aria-modal="true" aria-label="Message actions" onClick={() => (performance.now() - opened.current > 450 ? onClose() : undefined)} onContextMenu={(e) => e.preventDefault()}>
        {/* WhatsApp dims the chat and leaves it sharp. */}
        <div className="absolute inset-0 bg-[var(--chat-menu-dim)]" style={{ animation: 'chat-fade 200ms ease-out both' }} />
        {place ? (
          <>
            <div
              ref={bar}
              className={cn('absolute z-10 max-h-[60vh] max-w-[calc(100vw-16px)] rounded-full bg-[var(--chat-menu-bar)] elevation-floating ring-1 ring-[var(--chat-line)]', more ? 'flex flex-wrap overflow-y-auto rounded-surface p-1.5' : 'h-[54.67px] overflow-hidden', mine ? 'origin-bottom-right' : 'origin-bottom-left')}
              style={{ width: IOS.bar, ...barAt(IOS.barGap), animation: 'chat-grow 200ms cubic-bezier(0.2, 0.9, 0.3, 1.2) both', ...edge }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={cn('flex items-center', more ? 'flex-wrap' : 'h-full pl-1')}>
                {(more ? [...QUICK_PHONE, ...MORE.filter((m) => !QUICK_PHONE.includes(m))] : QUICK_PHONE).map((e, n) => (
                  <button
                    key={e}
                    ref={hapticTap}
                    type="button"
                    onClick={() => onReact(current === e ? '' : e)}
                    className="flex h-[42.8px] shrink-0 items-center justify-center text-title leading-none transition-transform active:scale-125"
                    style={{ width: IOS_CELL, animation: `chat-pop 300ms ${40 + Math.min(n, 6) * 22}ms cubic-bezier(0.2, 0.9, 0.3, 1.4) both` }}
                    aria-label={current === e ? `Remove ${e}` : `React ${e}`}
                  >
                    {/* The one chosen sits on a circle that stays inside its own cell, clear of the "+". */}
                    <span className={cn('flex size-[38px] items-center justify-center rounded-full', current === e ? 'bg-[var(--chat-press-strong)]' : '')}>{e}</span>
                  </button>
                ))}
              </div>
              {more ? null : (
                <button type="button" onClick={() => setMore(true)} className="absolute right-[9.8px] top-1/2 flex size-[35.8px] -translate-y-1/2 items-center justify-center rounded-full bg-[var(--chat-menu-plus)] text-[var(--chat-menu-plus-ink)]" aria-label="More reactions">
                  <Plus className="size-[25px]" strokeWidth={2.2} />
                </button>
              )}
            </div>
            <div ref={holder} className={cn('absolute', place.clipped ? 'overflow-hidden [mask-image:linear-gradient(to_bottom,#000_calc(100%-28px),transparent)]' : '')} style={{ top: place.top, left: place.left, width: place.width, height: place.height }} />
            <div
              className={cn('absolute overflow-hidden rounded-card bg-[var(--chat-menu)] pb-2 pt-1 elevation-floating ring-1 ring-[var(--chat-line)]', mine ? 'origin-top-right' : 'origin-top-left')}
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
                  <button type="button" className={line} onClick={onSelect}>
                    <span className={icon}><CheckSquare strokeWidth={1.6} aria-hidden /></span> Select
                  </button>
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
                  {/* Every message has its info in Impulse, its app at least (the owner, 2026-12-05). */}
                  <button type="button" className={line} onClick={onInfo}>
                    <span className={icon}><Info strokeWidth={1.6} aria-hidden /></span> Info
                  </button>
                  <button type="button" className={line} onClick={() => onStar(!item.starred)}>
                    <span className={icon}>{item.starred ? <StarOff strokeWidth={1.6} aria-hidden /> : <Star strokeWidth={1.6} aria-hidden />}</span> {item.starred ? 'Unstar' : 'Star'}
                  </button>
                  <button type="button" className={cn(line, 'text-[var(--chat-menu-red)]')} onClick={onDelete}>
                    <span className={icon}><Trash2 strokeWidth={1.6} aria-hidden /></span> Delete
                  </button>
                  <div className="mx-6 my-2 h-[0.33px] bg-[var(--chat-menu-line)]" />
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
    <div className="fixed inset-0 z-50 select-none [-webkit-touch-callout:none]" role="dialog" aria-modal="true" aria-label="Message actions" onClick={() => (performance.now() - opened.current > 450 ? onClose() : undefined)} onContextMenu={(e) => e.preventDefault()}>
      {/* Each part comes in with an animation of its own that starts the moment it exists: nothing waits on a callback. */}
      <div className="absolute inset-0 bg-[var(--chat-menu-dim)]" style={{ animation: 'chat-fade 200ms ease-out both' }} />
      {place ? (
        <>
          <div
            ref={bar}
            className={cn('absolute z-10 flex max-h-[60vh] max-w-[calc(100vw-16px)] flex-wrap items-center rounded-round bg-[var(--chat-rx-bar)] elevation-floating', more ? 'overflow-y-auto p-1.5' : 'pl-2', mine ? 'origin-bottom-right' : 'origin-bottom-left')}
            style={{ width: andBar, minHeight: AND.barH, ...barAt(8), animation: 'chat-grow 200ms cubic-bezier(0.2, 0.9, 0.3, 1.2) both', ...side }}
            onClick={(e) => e.stopPropagation()}
          >
            {(more ? [...QUICK_PHONE, ...MORE.filter((m) => !QUICK_PHONE.includes(m))] : QUICK_PHONE).map((e, n) => (
              <button
                key={e}
                ref={hapticTap}
                type="button"
                onClick={() => onReact(current === e ? '' : e)}
                className="flex h-[48px] shrink-0 items-center justify-center text-title leading-none transition-transform active:scale-125"
                style={{ width: andCell, animation: `chat-pop 300ms ${40 + Math.min(n, 6) * 22}ms cubic-bezier(0.2, 0.9, 0.3, 1.4) both` }}
                aria-label={current === e ? `Remove ${e}` : `React ${e}`}
              >
                <span className={cn('flex size-10 items-center justify-center rounded-full', current === e ? 'bg-[var(--chat-press-strong)]' : '')}>{e}</span>
              </button>
            ))}
            {more ? null : (
              <button type="button" onClick={() => setMore(true)} className="absolute top-1/2 flex -translate-y-1/2 items-center justify-center rounded-full bg-[var(--chat-rx-plus)] text-[var(--chat-rx-plus-ink)]" style={{ right: AND.plusEnd, width: AND.plus, height: AND.plus }} aria-label="More reactions">
                <Plus className="size-[25px]" strokeWidth={1.8} />
              </button>
            )}
          </div>
          <div ref={holder} className={cn('absolute', place.clipped ? 'overflow-hidden [mask-image:linear-gradient(to_bottom,#000_calc(100%-28px),transparent)]' : '')} style={{ top: place.top, left: place.left, width: place.width, height: place.height }} />
          <div
            ref={menu}
            className={cn('absolute w-60 divide-y divide-[var(--chat-line)] overflow-hidden rounded-card bg-[var(--chat-surface)] elevation-floating ring-1 ring-[var(--chat-line)]', mine ? 'origin-top-right' : 'origin-top-left')}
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
            <button type="button" className={row} onClick={onInfo}>
              Info <Info className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />
            </button>
            <button type="button" className={row} onClick={onSelect}>
              Select <CheckSquare className="size-5 text-[var(--chat-ink-soft)]" aria-hidden />
            </button>
            <button type="button" className={cn(row, 'text-[var(--chat-menu-red)]')} onClick={onDelete}>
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
          {/* Info (every message has it, the owner, 2026-12-05) and Delete. */}
          <div className="h-[49px]" />
          <div className="h-[49px]" />
        </div>
      )}
    </div>
  )
}

/**
 * The card a computer opens beside a message's arrow or emoji button (or at a right-click). Its place: under the
 * button, flipped above it when it would run off the bottom (Campfire's popup_controller.js keeps 90px clear),
 * held inside the window at the sides. Esc and a click outside close it; nothing else on the page dims.
 */
function DeskCard(p: {
  target: MenuTarget
  mine: boolean
  more: boolean
  setMore: (v: boolean) => void
  current?: string
  file?: { url: string; name?: string }
  share: () => Promise<void>
  onReact: (emoji: string) => void
  onReply: () => void
  onForward: () => void
  onStar: (on: boolean) => void
  onDelete: () => void
  onInfo: () => void
  onSelect: () => void
  onClose: () => void
}) {
  const { target, mine } = p
  const card = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ top: number; left: number }>()
  useLayoutEffect(() => {
    const c = card.current
    if (!c) return
    // Worked out here, not on each render: a new rect every render would run this again for ever (review of PR #243).
    const a = target.anchor ?? target.el.getBoundingClientRect()
    const w = c.offsetWidth
    const h = c.offsetHeight
    const vw = window.innerWidth
    const vh = window.innerHeight
    // The quick reactions, as WhatsApp Web's (the owner's recording, 2026-12-05): centred over the button that opened
    // them, just above it (below where there is no room above).
    if (target.mode === 'react' && !p.more) {
      const over = a.top - 2 - h
      setAt({ top: over < 8 ? a.bottom + 2 : over, left: Math.min(vw - w - 8, Math.max(8, a.left + a.width / 2 - w / 2)) })
      return
    }
    const below = a.bottom + 6
    const top = below + h > vh - 12 ? Math.max(8, a.top - 6 - h) : below
    // Mine open towards the left of the button, theirs towards the right, as each sits on its side.
    const left = Math.min(vw - w - 8, Math.max(8, mine ? a.right - w : a.left))
    setAt({ top, left })
  }, [target, mine, p.more])
  const row = 'flex w-full items-center gap-3 rounded-small px-3 py-2 text-left text-small/[inherit] hover:bg-[var(--chat-press)]'
  const icon = 'size-[18px] shrink-0 text-[var(--chat-ink-soft)]'
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={target.mode === 'react' ? 'React' : 'Message actions'} onMouseDown={p.onClose} onContextMenu={(e) => (e.preventDefault(), p.onClose())}>
      <div
        ref={card}
        className={cn(
          'absolute',
          // WhatsApp Web's quick reactions: a pill 41 tall, its emoji 18 every 33.75, the one under the mouse on a grey
          // circle 33 across and never grown (the owner, 2026-12-05, from his recording), the one chosen on the same
          // circle, and a plain "+".
          target.mode === 'react' && !p.more
            ? 'flex h-[41px] items-center rounded-full bg-[var(--chat-react-bar)] pl-1 pr-1 elevation-floating ring-1 ring-[var(--chat-react-ring)]'
            : 'rounded-card bg-[var(--chat-surface)] p-1.5 elevation-floating ring-1 ring-[var(--chat-line)]',
        )}
        style={{ top: at?.top ?? -9999, left: at?.left ?? -9999, animation: at ? 'chat-grow 150ms ease-out both' : undefined }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {target.mode === 'react' ? (
          p.more ? (
          <div className="flex w-[17.5rem] flex-wrap items-center gap-0.5">
            {[...QUICK, ...MORE].map((e) => (
              <button key={e} type="button" onClick={() => p.onReact(p.current === e ? '' : e)} className={cn('flex size-9 items-center justify-center rounded-full text-heading/[inherit] transition-transform hover:scale-110', p.current === e ? 'bg-[var(--chat-press-strong)]' : 'hover:bg-[var(--chat-press)]')} aria-label={p.current === e ? `Remove ${e}` : `React ${e}`}>
                {e}
              </button>
            ))}
          </div>
          ) : (
          <div className="flex items-center">
            {QUICK.map((e) => (
              <button key={e} type="button" onClick={() => p.onReact(p.current === e ? '' : e)} className="group flex h-[41px] w-[33.75px] items-center justify-center" aria-label={p.current === e ? `Remove ${e}` : `React ${e}`}>
                <span className={cn('flex size-[33px] items-center justify-center rounded-full text-body leading-none transition-colors duration-150', p.current === e ? 'bg-[var(--chat-react-hover)]' : 'group-hover:bg-[var(--chat-react-hover)]')}>{e}</span>
              </button>
            ))}
            <button type="button" onClick={() => p.setMore(true)} className="group flex h-[41px] w-[33.75px] items-center justify-center text-[var(--chat-ink)]" aria-label="More reactions">
              <span className="flex size-[33px] items-center justify-center rounded-full transition-colors duration-150 group-hover:bg-[var(--chat-react-hover)]"><Plus className="size-[18px]" strokeWidth={2} /></span>
            </button>
          </div>
          )
        ) : (
          <div className="w-52">
            <button type="button" className={row} onClick={p.onReply}><Reply className={icon} aria-hidden /> Reply</button>
            <button type="button" className={row} onClick={p.onForward}><Forward className={icon} aria-hidden /> Forward</button>
            {target.item.text ? <button type="button" className={row} onClick={() => void navigator.clipboard?.writeText(target.item.text).finally(p.onClose)}><Copy className={icon} aria-hidden /> Copy</button> : null}
            <button type="button" className={row} onClick={() => p.onStar(!target.item.starred)}>{target.item.starred ? <StarOff className={icon} aria-hidden /> : <Star className={icon} aria-hidden />} {target.item.starred ? 'Unstar' : 'Star'}</button>
            {p.file ? <a className={row} href={p.file.url} download={p.file.name ?? ''} target="_blank" rel="noopener noreferrer" onClick={p.onClose}><Download className={icon} aria-hidden /> Download</a> : null}
            <button type="button" className={row} onClick={p.onInfo}><Info className={icon} aria-hidden /> Info</button>
            <button type="button" className={row} onClick={p.onSelect}><CheckSquare className={icon} aria-hidden /> Select messages</button>
            <div className="mx-2 my-1 h-px bg-[var(--chat-line)]" />
            <button type="button" className={cn(row, 'text-[var(--chat-menu-red)]')} onClick={p.onDelete}><Trash2 className="size-[18px] shrink-0" aria-hidden /> Delete</button>
          </div>
        )}
      </div>
    </div>
  )
}

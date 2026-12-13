// Pictures and videos full screen, as WhatsApp opens them. The picture flies out of its thumbnail and back
// into it; a swipe sideways follows the finger to the next one in the conversation; a drag downwards pulls it
// away as the dark behind it fades; two fingers zoom about where they are; a double tap zooms in on that
// spot; a tap hides and shows the bars. Under it: its caption, and Share, Forward, Star and Delete.
//
// How it moves is the technique of the best web chat apps (read in Telegram's two; written afresh here):
// the rules are in lib/gesture.ts and lib/viewer.ts.
import { habits } from '@/lib/habits'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, Forward, Share2, Star, Trash2 } from 'lucide-react'
import { dayLabel, isVideo, timeLabel, type ChatFile } from '@/lib/chat'
import { gesture, rubber } from '@/lib/gesture'
import { clampPan, fromThumb, loose, settle, zoomAbout, type View } from '@/lib/viewer'
import { claimSound } from '@/components/chat/voice'
import { cn } from '@/lib/utils'
import { RADIUS } from '../../../../shared/tokens.ts'

export interface Shown { file: ChatFile; at: string; from: string; id?: string; caption?: string; starred?: boolean }

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const GAP = 40

export function Viewer({ all, start, onClose, names, onForward, onStar, onDelete }: { all: Shown[]; start: number; onClose: () => void; names: (from: string) => string; onForward?: (s: Shown) => void; onStar?: (s: Shown, on: boolean) => void; onDelete?: (s: Shown) => void }) {
  const [i, setI] = useState(start)
  const [chrome, setChrome] = useState(true)
  const [stars, setStars] = useState<Record<string, boolean>>({})
  const stage = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const pic = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLDivElement>(null)
  const view = useRef<View>({ x: 0, y: 0, z: 1 })
  const closing = useRef(false)
  const s = all[i]
  const index = useRef(i)
  index.current = i

  const draw = (v: View, animate = false) => {
    const el = pic.current
    if (!el) return
    view.current = v
    el.style.transition = animate ? `transform 260ms ${EASE}` : 'none'
    el.style.transform = `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.z})`
  }
  const thumbOf = (file: ChatFile) => document.querySelector<HTMLElement>(`[data-media="${CSS.escape(file.url)}"]`)
  /** The picture's own box at zoom 1 (not the whole slide), for limits and for the flight. */
  const box = () => pic.current?.firstElementChild?.getBoundingClientRect()

  // Out of its thumbnail, into place.
  useLayoutEffect(() => {
    const el = pic.current
    const to = el?.firstElementChild?.getBoundingClientRect()
    const from = s ? thumbOf(s.file)?.getBoundingClientRect() : undefined
    if (back.current) back.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' })
    if (el && to && from && to.width) {
      const f = fromThumb(from, to)
      el.animate([{ transform: `translate3d(${f.x}px, ${f.y}px, 0) scale(${f.s})`, borderRadius: `${RADIUS.card}px` }, { transform: 'none' }], { duration: 200, easing: EASE })
    } else el?.animate([{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'ease-out' })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  /** Back into its thumbnail (or away downwards when that has scrolled out of sight), then gone. */
  const close = () => {
    if (closing.current) return
    closing.current = true
    const el = pic.current
    const cur = all[index.current]
    const to = box()
    const from = cur ? thumbOf(cur.file)?.getBoundingClientRect() : undefined
    const v = view.current
    back.current?.animate([{ opacity: Number(back.current.style.opacity || 1) }, { opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'forwards' })
    setChrome(false)
    const onScreen = from && from.bottom > 0 && from.top < window.innerHeight
    let a: Animation | undefined
    if (el && to && from && onScreen && to.width) {
      // `to` is the picture as it is drawn now; the thumbnail's place is worked out against where it rests.
      const rest = { left: to.left - v.x - (to.width - to.width / v.z) / 2, top: to.top - v.y - (to.height - to.height / v.z) / 2, width: to.width / v.z, height: to.height / v.z }
      const f = fromThumb(from, rest)
      a = el.animate([{ transform: `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.z})` }, { transform: `translate3d(${f.x}px, ${f.y}px, 0) scale(${f.s})`, borderRadius: `${RADIUS.card}px` }], { duration: 200, easing: EASE, fill: 'forwards' })
    } else if (el) a = el.animate([{ transform: `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.z})`, opacity: 1 }, { transform: `translate3d(${v.x}px, ${v.y + 160}px, 0) scale(${v.z * 0.9})`, opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'forwards' })
    if (a) a.onfinish = onClose
    else onClose()
    // Whatever happens to the animation, the viewer does not stay.
    window.setTimeout(onClose, 320)
  }

  const go = (n: number) => {
    if (n < 0 || n >= all.length || n === index.current) return false
    draw({ x: 0, y: 0, z: 1 })
    setI(n)
    return true
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key === 'ArrowLeft') go(index.current - 1)
      if (e.key === 'ArrowRight') go(index.current + 1)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = stage.current
    if (!el) return
    let from: View = { x: 0, y: 0, z: 1 }
    const size = () => {
      const r = box()
      const z = view.current.z
      return { w: (r?.width ?? 0) / z, h: (r?.height ?? 0) / z }
    }
    const setTrack = (x: number, animate: boolean) => {
      const t = track.current
      if (!t) return
      t.style.transition = animate ? `transform 300ms ${EASE}` : 'none'
      t.style.transform = x ? `translate3d(${x}px, 0, 0)` : ''
    }
    return gesture(el, {
      axis: 'both',
      edge: 0,
      onStart: () => void (from = { ...view.current }),
      onMove: (d, axis) => {
        if (from.z > 1.02) {
          // Zoomed in: the finger moves the picture, within its edges (with a little give).
          const { w, h } = size()
          const lim = clampPan({ x: 1e6, y: 1e6, z: from.z }, w, h, window.innerWidth, window.innerHeight)
          return draw({ z: from.z, x: rubber(from.x + d.dx, -lim.x, lim.x), y: rubber(from.y + d.dy, -lim.y, lim.y) })
        }
        if (axis === 'x') {
          // Sideways: the row of pictures follows, stiffer at either end.
          const end = (d.dx > 0 && index.current === 0) || (d.dx < 0 && index.current === all.length - 1)
          return setTrack(end ? d.dx / 3 : d.dx, false)
        }
        // Downwards (or up): the picture comes away and the dark behind it thins.
        const far = Math.min(1, Math.abs(d.dy) / 320)
        draw({ x: d.dx / 3, y: d.dy, z: 1 - far * 0.25 })
        if (back.current) back.current.style.opacity = String(1 - far * 0.85)
      },
      onEnd: (d, axis) => {
        if (from.z > 1.02) {
          const { w, h } = size()
          return draw(clampPan(view.current, w, h, window.innerWidth, window.innerHeight), true)
        }
        if (axis === 'x') {
          const dir = d.dx < -50 || d.vx < -0.5 ? 1 : d.dx > 50 || d.vx > 0.5 ? -1 : 0
          const n = index.current + dir
          if (dir && n >= 0 && n < all.length) {
            // Carry on to where the next picture is, then show it in place.
            setTrack(-dir * (window.innerWidth + GAP), true)
            return void window.setTimeout(() => (setTrack(0, false), go(n)), 290)
          }
          return setTrack(0, true)
        }
        if (Math.abs(d.dy) > 110 || Math.abs(d.vy) > 0.7) return close()
        draw({ x: 0, y: 0, z: 1 }, true)
        if (back.current) back.current.animate([{ opacity: Number(back.current.style.opacity || 1) }, { opacity: 1 }], { duration: 200, fill: 'forwards' }).onfinish = () => back.current && (back.current.style.opacity = '1')
      },
      onPinchStart: () => {
        if (all[index.current] && isVideo(all[index.current]!.file)) return false
        from = { ...view.current }
      },
      onPinch: (p) => draw(zoomAbout({ ...from, x: from.x + p.dx, y: from.y + p.dy }, loose(from.z * p.scale), p.cx, p.cy, window.innerWidth / 2, window.innerHeight / 2)),
      onPinchEnd: () => {
        const v = view.current
        const z = settle(v.z)
        if (z <= 1.02) return draw({ x: 0, y: 0, z: 1 }, true)
        const { w, h } = size()
        draw(clampPan(z === v.z ? v : zoomAbout(v, z, window.innerWidth / 2, window.innerHeight / 2, window.innerWidth / 2, window.innerHeight / 2), w, h, window.innerWidth, window.innerHeight), true)
      },
    })
  }, [all.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // One tap hides or shows the bars; two close together zoom in on that spot, or back out.
  const tap = useRef<{ t: number; x: number; y: number; timer?: number } | undefined>(undefined)
  const onTap = (e: React.MouseEvent) => {
    if (s && isVideo(s.file)) return
    const now = performance.now()
    const last = tap.current
    if (last && now - last.t < 300 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40) {
      window.clearTimeout(last.timer)
      tap.current = undefined
      const v = view.current
      if (v.z > 1.02) return draw({ x: 0, y: 0, z: 1 }, true)
      const r = box()
      const z = 3
      const next = zoomAbout(v, z, e.clientX, e.clientY, window.innerWidth / 2, window.innerHeight / 2)
      return draw(clampPan(next, r?.width ?? 0, r?.height ?? 0, window.innerWidth, window.innerHeight), true)
    }
    tap.current = { t: now, x: e.clientX, y: e.clientY, timer: window.setTimeout(() => setChrome((c) => !c), 280) }
  }

  if (!s) return null
  const starred = s.id ? (stars[s.id] ?? !!s.starred) : false
  const share = async () => {
    try {
      const blob = await (await fetch(s.file.url)).blob()
      const name = s.file.name ?? `impulse-${Date.now()}.${(s.file.mime.split('/')[1] ?? 'jpg').replace('jpeg', 'jpg')}`
      const file = new File([blob], name, { type: s.file.mime })
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] })
      else {
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = name
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 5000)
      }
    } catch {
      /* the person closed the sheet */
    }
  }
  const slide = (n: number, cur: boolean) => {
    const x = all[n]
    if (!x) return null
    const media = isVideo(x.file) ? (
      <video key={x.file.url} src={cur ? x.file.url : `${x.file.url}#t=0.1`} controls={cur} autoPlay={cur} playsInline preload="metadata" className="max-h-full max-w-full" onPlay={(e) => claimSound(e.currentTarget as unknown as HTMLAudioElement)} />
    ) : (
      <img key={x.file.url} src={x.file.url} alt={x.file.name ?? 'Photo'} draggable={false} className="max-h-full max-w-full select-none object-contain" />
    )
    return (
      <div className="absolute inset-0 flex items-center justify-center" style={{ transform: `translate3d(${(n - i) * (window.innerWidth + GAP)}px, 0, 0)` }} aria-hidden={!cur}>
        {cur ? <div ref={pic} className="flex max-h-full max-w-full items-center justify-center will-change-transform">{media}</div> : media}
      </div>
    )
  }
  const bar = 'flex size-11 items-center justify-center rounded-full hover:bg-white/10 active:bg-white/15'
  return (
    <div role="dialog" aria-modal="true" aria-label="Photo viewer" className="fixed inset-0 z-[60] text-white">
      <div ref={back} className="absolute inset-0 bg-black" />
      <div ref={stage} className="absolute inset-0 touch-none overflow-hidden" onClick={onTap}>
        <div ref={track} className="absolute inset-0">
          {slide(i - 1, false)}
          {slide(i, true)}
          {slide(i + 1, false)}
        </div>
      </div>
      <div className={cn('absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/70 to-transparent px-2 pb-6 pt-[max(0.5rem,var(--status-clear,env(safe-area-inset-top)))] transition-opacity duration-200', chrome ? 'opacity-100' : 'pointer-events-none opacity-0')}>
        <button type="button" onClick={close} className={bar} aria-label="Close">
          <ArrowLeft className="size-6" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-body/[inherit] font-medium">{names(s.from)}</div>
          <div className="text-fine/[inherit] text-white/70">
            {dayLabel(s.at)}, {timeLabel(s.at)}
          </div>
        </div>
        {all.length > 1 ? <span className="pr-2 text-small/[inherit] text-white/70">{i + 1} of {all.length}</span> : null}
      </div>
      <div className={cn('absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-8 transition-opacity duration-200', chrome ? 'opacity-100' : 'pointer-events-none opacity-0')}>
        {s.caption ? <p className="mb-2 line-clamp-4 whitespace-pre-wrap px-1 text-center text-body leading-snug">{s.caption}</p> : null}
        <div className="flex items-center justify-around">
          {/* On a computer, WhatsApp Web's download button (its file, saved where downloads go); on a phone, its share sheet. */}
          {habits() === 'web' || typeof navigator.share !== 'function' ? (
            <a href={s.file.url} download={s.file.name ?? ''} target="_blank" rel="noopener noreferrer" className={bar} aria-label="Download">
              <Download className="size-[22px]" />
            </a>
          ) : (
            <button type="button" onClick={() => void share()} className={bar} aria-label="Share">
              <Share2 className="size-[22px]" />
            </button>
          )}
          {onForward && s.id ? (
            <button type="button" onClick={() => onForward(s)} className={bar} aria-label="Forward">
              <Forward className="size-[22px]" />
            </button>
          ) : null}
          {onStar && s.id ? (
            <button type="button" onClick={() => (setStars((m) => ({ ...m, [s.id!]: !starred })), onStar(s, !starred))} className={bar} aria-label={starred ? 'Unstar' : 'Star'} aria-pressed={starred}>
              <Star className={cn('size-[22px]', starred ? 'fill-current' : '')} />
            </button>
          ) : null}
          {onDelete && s.id ? (
            <button type="button" onClick={() => onDelete(s)} className={bar} aria-label="Delete">
              <Trash2 className="size-[22px]" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

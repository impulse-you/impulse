// One thing in the conversation, in Impulse's own look (issue #242), built on Campfire's message (37signals, MIT;
// app/assets/stylesheets/messages.css): a calm block with a small line on top for who and when, theirs on mist
// and mine in ink, runs from one sender merged, reactions as pills inside. WhatsApp's habits stay: ticks by the
// time (blue when read), a name colour per person in a group, the picture beside a run on each platform's side.
// Only how it looks lives here; what happens on a tap is passed in.
import { createContext, memo, useContext, useEffect, useId, useState, type ReactNode } from 'react'
import { ChevronDown, Clock, Download, Forward, Link, Mail, X, MapPin, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Play, RotateCcw, SmilePlus, Star, User, Video } from 'lucide-react'
import { bigEmoji, blocksOf, callLabel, fileType, hostOf, href, isImage, isVideo, linkify, mapLink, size, styled, timeLabel, type ChatFile, type ChatItem } from '@/lib/chat'
import { VoicePlayer } from '@/components/chat/voice'
import { MapThumb } from '@/components/chat/map'
import { cn } from '@/lib/utils'
import { ImpulseAvatar } from '@/components/chat/wa-icons'
import { habits } from '@/lib/habits'
import { isWarm } from '@/lib/warm'
import { useQueryClient } from '@tanstack/react-query'
import type { Me } from '@/lib/api'
import { findWhens, type When } from '@/lib/when'
import type { WhenTap } from '@/components/chat/when-sheet'

/**
 * How a picture in a bubble is loaded. One already decoded (lib/warm.ts) is drawn in the same frame as the bubble,
 * as WhatsApp draws it; any other loads when it nears the screen and is decoded off the main thread.
 */
const drawn = (url: string) => (isWarm(url) ? ({ loading: 'eager', decoding: 'sync' } as const) : ({ loading: 'lazy', decoding: 'async' } as const))

export type Status = 'sending' | 'failed' | 'sent' | 'read'

/**
 * WhatsApp's ticks, to its measurements on an iPhone (the owner's screenshots at 3x, 2026-12-03, fitted to 97%
 * of their pixels): a check of a 1.44 pt stroke, its short stroke from (0.73, 6.59) down to (3.33, 9.25) and its
 * long one up to (9.98, 0.70), in a 10.67 x 10 box. The double tick repeats it 4.35 pt to the right, its short
 * stroke starting 69% of the way down, in a 15 x 10 box. On the chats list WhatsApp draws them larger (17.67 x
 * 11.33, a 1.77 pt stroke). A clock while sending; two grey once Impulse has it (Impulse is the recipient, so
 * stored is delivered); two blue once read.
 */
const TICK = {
  bubble: { w: 15, h: 10, single: 10.67, stroke: 1.444, a: [0.728, 6.591], b: [3.328, 9.25], c: [9.976, 0.7], dx: 4.345, t: 0.688 },
  list: { w: 17.67, h: 11.33, single: 12.67, stroke: 1.769, a: [0.993, 7.417], b: [4.327, 10.347], c: [11.672, 1.115], dx: 5.036, t: 0.672 },
} as const

export function TickMark({ read, double = true, size = 'bubble', className }: { read?: boolean; double?: boolean; size?: keyof typeof TICK; className?: string }) {
  const k = TICK[size]
  const [ax, ay] = k.a
  const [bx, by] = k.b
  const [cx, cy] = k.c
  const w = double ? k.w : k.single
  const sx = ax + (bx - ax) * k.t + k.dx
  const sy = ay + (by - ay) * k.t
  return (
    <svg viewBox={`0 0 ${w} ${k.h}`} width={w} height={k.h} fill="none" stroke="currentColor" strokeWidth={k.stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn('shrink-0 overflow-visible', read ? 'text-[var(--chat-tick-read)]' : 'text-[var(--chat-tick)]', className)}>
      <path d={`M${ax} ${ay}L${bx} ${by}L${cx} ${cy}`} />
      {double ? <path d={`M${sx.toFixed(3)} ${sy.toFixed(3)}L${bx + k.dx} ${by}L${cx + k.dx} ${cy}`} /> : null}
    </svg>
  )
}

export function Ticks({ status }: { status: Status }) {
  if (status === 'sending') return <Clock className="size-3.5 text-[var(--chat-meta)]" aria-label="Sending" />
  if (status === 'failed') return <RotateCcw className="size-3.5 text-bad" aria-label="Not sent" />
  return (
    <span role="img" aria-label={status === 'read' ? 'Read' : 'Delivered'} className="inline-flex">
      {/* Placed as WhatsApp places it: 4.3 pt after the time, its top 1.3 pt over the time's capitals. */}
      <TickMark read={status === 'read'} className="-ml-[0.67px] -translate-y-[0.33px]" />
    </span>
  )
}

/** Whether the message being drawn is starred: its time then carries a small star, as in WhatsApp. */
const Starred = createContext(false)
/** The message whose text is being drawn and when it was sent: its dates and times are marked (lib/when.ts). */
const Dated = createContext<DatedText | null>(null)
/**
 * A message's dates and times, read once over the whole text: a time with no day takes the day of one before it in the
 * message, even on another line or in bold (lib/when.ts), which reading each piece alone would lose. The pieces are
 * drawn in the text's order, so the n-th "7:30" drawn is the n-th found (`used` counts them per draw). Each phrase keeps
 * the place it was given (`given`, by the piece's own id), so drawing a piece again (React's StrictMode draws twice, a
 * piece may redraw alone) counts nothing twice (review of PR #243).
 */
interface DatedText { sent: Date; text: string; whens: () => When[]; used: Map<string, number>; given: Map<string, number> }
function datedText(text: string, sent: Date): DatedText {
  let whens: When[] | undefined
  return { sent, text, whens: () => (whens ??= findWhens(text, sent)), used: new Map(), given: new Map() }
}
/**
 * The time and, on mine, the ticks, in the bubble's bottom corner as WhatsApp places them (the owner, 2026-12-04):
 * `corner` pins them to the corner of the block (the text leaves room for them with `Room`), `over` sits them on
 * a picture that has no text under it, and otherwise they are a row of their own at the bottom right.
 */
function Meta({ at, status, over, corner, ghost }: { at: string; status?: Status; over?: boolean; corner?: boolean; ghost?: boolean }) {
  const starred = useContext(Starred)
  return (
    <span data-meta className={cn('inline-flex items-center gap-1 whitespace-nowrap text-[length:var(--chat-time)] leading-none tabular-nums', over ? 'absolute bottom-1.5 right-2 rounded-full bg-black/40 px-1.5 py-1 text-white' : status ? 'text-[var(--chat-meta-out)]' : 'text-[var(--chat-meta-in)]', corner ? 'absolute bottom-[var(--mb,6px)] right-[var(--mx,var(--bx))]' : '')}>
      {starred ? <Star className="size-2.5 fill-current" aria-label="Starred" /> : null}
      {timeLabel(at)}
      {status ? (ghost ? (status === 'sending' ? <span className="size-3.5" /> : <TickMark read={status === 'read'} className="-ml-[0.67px]" />) : <Ticks status={status} />) : null}
    </span>
  )
}

/**
 * Room at the end of the text for the time pinned in the corner, so the last line never runs under it: an unseen copy
 * of the time, so it is exactly as wide as this time ("1:23" on a 24-hour phone is far narrower than "12:00 PM"), plus
 * the gap WhatsApp leaves before it. Android's 6 (9 between the letters) is measured from the owner's screenshots (2026-12-04); the iPhone and
 * computer keep the gap they had beside a time like "3:01 PM".
 */
function Room({ at, status }: { at: string; status?: Status }) {
  const where = habits()
  return (
    <span aria-hidden className={cn('invisible inline-flex', where === 'ios' ? 'ml-[20.2px]' : where === 'web' ? 'ml-[19.5px]' : 'ml-[6px]')}>
      <Meta at={at} status={status} ghost />
    </span>
  )
}
/** The time as a row of its own, at the bottom right of a block with no text to sit beside (WhatsApp's place). */
const MetaRow = ({ at, status }: { at: string; status?: Status }) => (
  <span className="mt-2 flex justify-end">
    <Meta at={at} status={status} />
  </span>
)

/** Text as WhatsApp shows it: *bold*, _italic_, ~strike~, `code`, and links that can be tapped. */
function Inline({ text, find }: { text: string; find?: string }) {
  const dated = useContext(Dated)
  const self = useId()
  // Its dates and times underlined, as WhatsApp's: a tap offers to add one to a calendar (chat/when-sheet.tsx).
  const dates = (s: string, key: string): ReactNode => {
    const found = dated ? findWhens(s, dated.sent) : []
    if (!found.length) return s
    const out: ReactNode[] = []
    let from = 0
    found.forEach((w, n) => {
      out.push(s.slice(from, w.at))
      // The same phrase as read in the whole message: its day and time, and where it sits in the message.
      const slot = `${self}:${key}:${n}:${w.text}`
      let k = dated!.given.get(slot)
      if (k === undefined) {
        k = dated!.used.get(w.text) ?? 0
        dated!.used.set(w.text, k + 1)
        dated!.given.set(slot, k)
      }
      const whole = dated!.whens().filter((x) => x.text === w.text)[k]
      const when = whole ?? { ...w, at: -1 }
      const open = (e: React.SyntheticEvent) => (e.stopPropagation(), window.dispatchEvent(new CustomEvent<WhenTap>('chat-when', { detail: { when, message: dated!.text } })))
      out.push(
        <span key={`${key}w${n}`} role="button" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open(e)} className="cursor-pointer underline decoration-1 underline-offset-2 [text-decoration-color:color-mix(in_srgb,currentColor_30%,transparent)]">
          {w.text}
        </span>,
      )
      from = w.at + w.text.length
    })
    out.push(s.slice(from))
    return <span key={key}>{out}</span>
  }
  const mark = (s: string, key: string): ReactNode => {
    if (!find) return dates(s, key)
    const at = s.toLowerCase().indexOf(find.toLowerCase())
    if (at < 0) return s
    return (
      <span key={key}>
        {s.slice(0, at)}
        <mark className="rounded bg-[color-mix(in_srgb,currentColor_20%,transparent)] text-inherit">{s.slice(at, at + find.length)}</mark>
        {mark(s.slice(at + find.length), key + 'm')}
      </span>
    )
  }
  return (
    <>
      {linkify(text).map((p, i) =>
        'link' in p ? (
          <a key={i} href={href(p.link)} target="_blank" rel="noopener noreferrer" className="break-all text-[var(--chat-link)] underline decoration-1 underline-offset-2" onClick={(e) => e.stopPropagation()}>
            {p.link}
          </a>
        ) : (
          styled(p.text).map((s, j) => {
            const k = `${i}-${j}`
            const body = mark(s.text, k)
            if (s.code) return <code key={k} className="rounded bg-[var(--chat-press)] px-1 font-mono text-[0.9em]">{body}</code>
            if (s.b) return <strong key={k}>{body}</strong>
            if (s.i) return <em key={k}>{body}</em>
            if (s.s) return <s key={k}>{body}</s>
            return <span key={k}>{body}</span>
          })
        ),
      )}
    </>
  )
}

/**
 * Text as WhatsApp shows it: *bold*, _italic_, ~strike~, `code`, links that can be tapped, and lists ("1. ", "- ")
 * with a hanging indent, so a wrapped line lines up under the words, not under the number.
 */
export function RichText({ text, find }: { text: string; find?: string }) {
  return (
    <>
      {blocksOf(text).map((b, i) =>
        'marker' in b ? (
          // An indented block with its marker hung in the margin, not a row of two: on the owner's iPhone the row's
          // text was laid out the line's full width and ran past the bubble (2026-12-04).
          <span key={i} className="block pl-[1.6em]">
            <span className="-ml-[1.6em] inline-block w-[1.6em] tabular-nums">{b.marker}</span>
            <Inline text={b.text} find={find} />
          </span>
        ) : b.text === '' ? (
          <span key={i} className="block h-[1.3em]" aria-hidden />
        ) : (
          <Inline key={i} text={b.text} find={find} />
        ),
      )}
    </>
  )
}

/** Pictures and videos: one fills the bubble; two to four make a grid; more show "+3" on the fourth. */
/**
 * One picture's shape and width, as WhatsApp shows it (the owner's screenshots, 2026-12-04): whole, at its own shape
 * from very wide to as tall as a phone's screenshot; a wide one the bubble's full width (288), a tall one up to 360
 * high and as narrow as that makes it. Several make a square grid 288 wide.
 */
/**
 * The size of a picture sent without one, read once it has loaded and kept for the visit: without it a tall
 * screenshot showed in a wide frame, cut off, where WhatsApp shows it whole (the owner's screenshots, 2026-12-04).
 */
const measured = new Map<string, { w: number; h: number } | 'failed'>()
function useMeasuredShape(f: ChatFile | undefined): { url: string; w: number; h: number } | undefined {
  const need = !!f && !f.doc && isImage(f) && !(f.w && f.h)
  const [, redraw] = useState(0)
  // Keyed by the address, not the file object (a new one each poll), and a picture that fails is not asked for again.
  const url = f?.url
  useEffect(() => {
    if (!need || !url || measured.has(url)) return
    const img = new Image()
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) return void measured.set(url, 'failed')
      measured.set(url, { w: img.naturalWidth, h: img.naturalHeight })
      redraw((n) => n + 1)
    }
    img.onerror = () => void measured.set(url, 'failed')
    img.src = url
  }, [need, url])
  const m = need && url ? measured.get(url) : undefined
  return m && m !== 'failed' && url ? { url, ...m } : undefined
}

export function pictureSize(files: ChatFile[]): { width: number; ratio?: number } {
  const f = files[0]
  if (files.length !== 1 || !f?.w || !f?.h) return { width: 288 }
  const ratio = Math.max(0.45, Math.min(2.4, f.w / f.h))
  return { width: Math.round(Math.min(288, 360 * ratio)), ratio }
}

function Gallery({ files, onOpen, meta, sending, top, bottom, flush }: { files: ChatFile[]; onOpen: (f: ChatFile) => void; meta?: ReactNode; sending?: ReactNode; /** First in the bubble, or last: it takes the bubble's edge there too. */ top?: boolean; bottom?: boolean; /** Edge to edge with no rim (`flushMedia`). */ flush?: boolean }) {
  const shown = files.slice(0, 4)
  const extra = files.length - 4
  const one = files.length === 1
  const { ratio } = pictureSize(files)
  return (
    // 3 pixels inside the bubble's edge, as WhatsApp's: the bubble a thin rim around it. Flush, it runs to the edges
    // and is rounded only where it meets the bubble's own corners.
    <div className={cn('relative overflow-hidden', flush ? cn('-mx-[var(--bx)]', top ? '-mt-[var(--by)] rounded-t-[var(--br)]' : '', bottom ? '-mb-[var(--bb)] rounded-b-[var(--br)]' : '') : cn('-mx-[calc(var(--bx)_-_3px)] rounded-[calc(var(--br)-3px)]', top ? '-mt-[calc(var(--by)_-_3px)]' : '', bottom ? '-mb-[calc(var(--bb)_-_3px)]' : ''), one ? '' : 'grid grid-cols-2 gap-0.5')}>
      {shown.map((f, i) => (
        <button
          key={f.url}
          type="button"
          data-media={f.url}
          onClick={(e) => (e.stopPropagation(), onOpen(f))}
          className={cn('relative block overflow-hidden bg-[var(--chat-press-strong)] bg-cover bg-center', one ? 'w-full' : 'aspect-square w-full', one && !ratio ? 'aspect-[4/5]' : '', files.length === 3 && i === 0 ? 'col-span-2 aspect-[2/1]' : '')}
          style={{ ...(one && ratio ? { aspectRatio: String(ratio) } : {}), ...(f.thumb ? { backgroundImage: `url(${f.thumb})` } : {}) }}
          aria-label={isVideo(f) ? 'Play video' : 'Open photo'}
        >
          {/* The tiny preview, blurred, holds the place until the picture itself is here. */}
          {f.thumb ? <span className="absolute inset-0 backdrop-blur-md" aria-hidden /> : null}
          {isVideo(f) ? (
            <>
              {/* Its first frame as a picture; a video sent before that was kept is drawn by the phone itself. */}
              {f.poster ? <img src={f.poster} alt="" {...drawn(f.poster)} draggable={false} className="relative size-full object-cover" /> : <video src={`${f.url}#t=0.1`} preload="metadata" muted playsInline className="relative size-full object-cover" />}
              {/* WhatsApp's (the owner's screenshot, 2026-12-04): a large light circle with a dark triangle, and at the
                  foot a camera and the length in white over a soft shade. */}
              <span className="absolute inset-0 m-auto flex size-14 items-center justify-center rounded-full bg-white/90 text-[#3b3b3b] shadow-[0_1px_6px_rgb(0_0_0/0.25)]">
                <Play className="size-7 translate-x-0.5 fill-current" strokeWidth={0} aria-hidden />
              </span>
              {f.seconds ? (
                <span className="absolute inset-x-0 bottom-0 flex items-end bg-gradient-to-t from-black/45 to-transparent px-2 pb-1.5 pt-6 text-[12.5px] font-medium text-white">
                  <Video className="mr-1 size-4 fill-current" strokeWidth={0} aria-hidden />
                  {Math.floor(f.seconds / 60)}:{String(f.seconds % 60).padStart(2, '0')}
                </span>
              ) : null}
            </>
          ) : (
            <img src={f.url} alt={f.name ?? 'Photo'} {...drawn(f.url)} draggable={false} className="relative size-full object-cover" />
          )}
          {i === 3 && extra > 0 ? <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-2xl font-medium text-white">+{extra}</span> : null}
        </button>
      ))}
      {/* While it goes up: the ring over the middle, with a cross to stop it. */}
      {sending ? <span className="absolute inset-0 flex items-center justify-center bg-[var(--chat-press-strong)]">{sending}</span> : null}
      {meta}
    </div>
  )
}


/** A ring that fills as a file goes up, with a cross to stop it. */
export function Sending({ progress, onCancel, dark }: { progress?: number; onCancel?: () => void; dark?: boolean }) {
  const p = Math.max(0.04, Math.min(1, progress ?? 0.04))
  const c = 2 * Math.PI * 18
  return (
    <button type="button" onClick={(e) => (e.stopPropagation(), onCancel?.())} className={cn('relative flex size-11 shrink-0 items-center justify-center rounded-full', dark ? 'bg-black/45 text-white' : 'bg-[var(--chat-press-strong)] text-[var(--chat-ink-soft)]')} aria-label="Cancel sending">
      <svg viewBox="0 0 44 44" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="22" cy="22" r="18" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
        <circle cx="22" cy="22" r="18" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - p)} style={{ transition: 'stroke-dashoffset 200ms linear' }} />
      </svg>
      <X className="size-4" aria-hidden />
    </button>
  )
}

/** A document: a page with its kind written on it, its name, type and size; tapping opens it. */
function Doc({ f, mine, sending }: { f: ChatFile; mine: boolean; sending?: ReactNode }) {
  const kind = fileType(f)
  return (
    <a href={sending ? undefined : f.url} target="_blank" rel="noopener noreferrer" download={f.name} onClick={(e) => e.stopPropagation()} className={cn('chat-hover-ring mt-0.5 flex min-w-56 items-center gap-3 rounded-[9px] p-2.5', mine ? 'bg-[var(--chat-card-panel-out)]' : 'bg-[var(--chat-surface)]')}>
      <span className={cn('relative flex h-11 w-9 shrink-0 items-end justify-center rounded-[5px] border pb-1 text-[9px] font-bold tracking-wide', mine ? 'border-[var(--chat-meta-out)]' : 'border-[var(--chat-line)] text-[var(--chat-ink-soft)]')}>
        {kind}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 block break-all text-[15px] leading-snug">{f.name ?? 'Document'}</span>
        <span className={cn('block text-xs', mine ? 'text-[var(--chat-meta-out)]' : 'text-[var(--chat-meta)]')}>
          {kind}
          {f.size ? ` · ${size(f.size)}` : ''}
        </span>
      </span>
      {sending ?? <Download className="size-5 shrink-0 text-[var(--chat-meta)]" aria-label="Download" />}
    </a>
  )
}

/** The shape of a link's picture, once known: a square one (a logo) makes the compact card, as WhatsApp's does. */
const shapes = new Map<string, 'wide' | 'square'>()
function useShape(src?: string): 'wide' | 'square' {
  const [shape, setShape] = useState(() => (src ? shapes.get(src) : undefined))
  useEffect(() => {
    if (!src || shapes.has(src)) return
    const i = new Image()
    i.onload = () => {
      const v = i.naturalWidth / Math.max(1, i.naturalHeight) < 1.35 ? 'square' : 'wide'
      shapes.set(src, v)
      setShape(v)
    }
    i.src = src
  }, [src])
  return shape ?? 'wide'
}

/**
 * A link's card as WhatsApp draws it (the owner's screenshots, 2026-12-04). Under my own message, opening it, the
 * picture runs the bubble's width at its own shape, with the title, the description (up to four lines) and the site
 * with its icon on a panel a shade darker than the bubble. Under theirs a square picture (107 on an iPhone) sits at the
 * left of a grey panel with the title, two lines of description and the site, 4px in from the bubble's edges; a wide
 * picture opening theirs takes the top as on mine. Sizes and colours are WhatsApp's on an iPhone, measured.
 */
function LinkCard({ p, mine, bleed }: { p: NonNullable<ChatItem['preview']>; mine: boolean; bleed?: boolean }) {
  const shape = useShape(p.image)
  const [ratio, setRatio] = useState<number>()
  const panel = mine ? 'bg-[var(--chat-card-panel-out)]' : 'bg-black/[0.04] dark:bg-white/[0.06]'
  const host = hostOf(p.url)
  const ink = mine ? 'text-[var(--chat-quote-ink-out)]' : 'text-[var(--chat-quote-ink)]'
  const soft = mine ? 'text-[var(--chat-card-desc-out)]' : 'text-[var(--chat-card-desc)]'
  const big = !!p.image && !!bleed && (mine || shape === 'wide')
  const site = (icon: boolean) => (
    <span className={cn('flex items-center gap-1.5 leading-[18px]', ink)}>
      <Link className="size-3 shrink-0" strokeWidth={2.4} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{host}</span>
      {/* The site's own icon, fetched once by the server and kept with the card (never asked of the site by a reader's
          phone, which would tell it who read the message); gone if the site has none. Hidden, not taken out: React
          still draws it, and takes it out itself when the card turns compact. */}
      {icon && p.icon ? <img src={p.icon} alt="" loading="lazy" className="-mr-1 h-[17px] w-auto max-w-[26px] shrink-0 rounded-[3px] object-contain" onError={(e) => (e.currentTarget.style.display = 'none')} /> : null}
    </span>
  )
  const open = { href: p.url, target: '_blank', rel: 'noopener noreferrer', onClick: (e: React.MouseEvent) => e.stopPropagation() }
  if (big && p.image)
    return (
      <a {...open} className="-mx-[var(--bx)] -mt-[var(--by)] mb-1 block overflow-hidden rounded-t-[var(--br)]">
        <img
          src={p.image}
          alt=""
          {...drawn(p.image)}
          draggable={false}
          onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight || undefined)}
          className="block w-full bg-white object-cover"
          // Its own shape, never taller than square nor wider than a link card's usual 1.91 to 1.
          style={{ aspectRatio: String(Math.min(1.91, Math.max(1, ratio ?? (shape === 'wide' ? 1.91 : 1)))) }}
        />
        <span className={cn('block pb-[10px] pl-[10px] pr-[10px] pt-[11px] text-[13.5px]', panel)}>
          <span className={cn('line-clamp-2 font-semibold leading-[18px]', ink)}>{p.title}</span>
          {p.description ? <span className={cn('mt-[4.5px] line-clamp-4 leading-[19px]', soft)}>{p.description}</span> : null}
          <span className="mt-[12.5px] block">{site(true)}</span>
        </span>
      </a>
    )
  return (
    <a {...open} className={cn('-mx-[calc(var(--bx)_-_var(--qi))] mb-1 flex overflow-hidden', habits() === 'ios' ? 'rounded-[calc(var(--br)_-_var(--qi))]' : 'rounded-[7px]', bleed ? '-mt-[calc(var(--by)_-_var(--qi))]' : 'mt-0.5', panel)}>
      {p.image ? <img src={p.image} alt="" {...drawn(p.image)} draggable={false} className="block size-[107px] shrink-0 self-start bg-white object-cover" /> : null}
      <span className="block min-h-[107px] min-w-0 flex-1 pb-[10px] pl-2 pr-2.5 pt-[9px] text-[13px]">
        <span className={cn('line-clamp-2 text-[12.5px] font-semibold leading-[17px]', ink)}>{p.title}</span>
        {p.description ? <span className={cn('mt-[2.5px] line-clamp-2 leading-[18.5px]', soft)}>{p.description}</span> : null}
        <span className="mt-[13.5px] block">{site(false)}</span>
      </span>
    </a>
  )
}

/**
 * A message's tail, as WhatsApp draws it (the owner's screenshots, 2026-12-04), in the bubble's own colour on the
 * corner it squares off: on an iPhone at the foot of the last message of a run, elsewhere at the top of the first.
 */
// An iPhone's tail, traced from the owner's screenshots of WhatsApp (2026-12-04), in points: u out past the bubble's side,
// v up from its foot. The outer edge flares from the side 12.6 up to the tip 5.85 out; the underside curves from the
// tip back up into the bubble's round corner, 7 in and 4 up, leaving WhatsApp's curl under it.
// Fewer of the traced points than were measured, joined by one smooth curve (the measured ones carried a pixel's
// jitter, and straight pieces between them showed as a wobble under the hairline, the owner, 2026-12-05).
const HOOK_EDGE: Array<[number, number]> = [[0, 12.6], [0.3, 10.7], [1.04, 8], [2, 6], [3.05, 4], [4.49, 2], [5.4, 0.9], [5.85, 0.35], [5.75, 0.08], [5.3, 0], [4, 0.02], [2, 0.33], [0, 0.67], [-2, 1.31], [-4, 2], [-5.5, 2.95], [-7, 3.97]]
/**
 * A smooth curve through points (Catmull-Rom, drawn as cubic Béziers), in an SVG's own units. `before` and `after` are
 * the points the ends lead from and to, so a curve can leave a straight side along it.
 */
function smoothThrough(pts: Array<[number, number]>, before = pts[0]!, after = pts[pts.length - 1]!): string {
  const at = (n: number) => (n < 0 ? before : n >= pts.length ? after : pts[n]!)
  let d = ''
  for (let n = 0; n < pts.length - 1; n++) {
    const p0 = at(n - 1), p1 = at(n), p2 = at(n + 1), p3 = at(n + 2)
    const f = (v: number) => v.toFixed(2)
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`
  }
  return d
}
// The hook in the SVG's units (x = 6 - u, y = top - v): down the side to 12.6 up, then the smooth curve round the tip
// and back under to the corner. The curve leaves the side straight down.
const hookPath = (top: number, start: Array<[number, number]>) => {
  const xy = (p: [number, number]): [number, number] => [6 - p[0], top - p[1]]
  const pts = HOOK_EDGE.map(xy)
  return start.map(xy).map(([x, y], n) => `${n ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join('') + `L${pts[0]![0].toFixed(2)} ${pts[0]![1].toFixed(2)}` + smoothThrough(pts, xy([0, 14]))
}

export function Tail({ mine, foot, corner = 19 }: { mine: boolean; foot: boolean; corner?: number }) {
  const clip = 'hook' + useId().replace(/[^a-zA-Z0-9]/g, '')
  if (habits() === 'android') return <AndroidTail mine={mine} />
  if (habits() === 'web') return <WebTail mine={mine} />
  // On an iPhone, at the foot: a hook laid over the bubble's corner, which stays round. Its straight side starts where
  // the bubble's own side is straight, `corner` up (19 on a message; 15.5 on the typing bubble, only 31 tall, whose
  // side curves in above that, so a hook started at 19 stood out there in a step). It reaches 8 into the corner, under
  // the time and ticks there (the bubble isolates).
  if (foot) {
    const top = Math.min(19, corner)
    const edge = hookPath(top, [[0, top]])
    const fill = hookPath(top, [[-8, top], [0, top]]) + `L${(6 + 8).toFixed(2)} ${(top - 5).toFixed(2)}Z`
    // The hairline stops where the bubble's own (its 0.5 ring) takes over: nowhere inside the ring's outer edge round the
    // corner, a circle of the corner's radius and a half. Drawn there as well, the two showed darker where they met on the
    // side, and the line ran on into the bubble past the notch under the hook instead of ending in its point (the owner,
    // 2026-12-05).
    const r = corner + 0.5, cx = 6 + corner, cy = top - corner
    const outside = `M-20 -20H${cx + 40}V${top + 20}H-20Z M${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}Z`
    return (
      <svg viewBox={`0 0 14 ${top}`} width="14" height={top} aria-hidden className={cn('absolute bottom-0 -z-[1] overflow-visible fill-current', mine ? '-right-[6px] -scale-x-100 text-[var(--chat-out)]' : '-left-[6px] text-[var(--chat-in)]')}>
        <clipPath id={clip}>
          <path d={outside} clipRule="evenodd" />
        </clipPath>
        {/* WhatsApp's hairline round the hook's outside, as round the bubble: drawn first, so the fill covers its inner half. */}
        <path d={edge} fill="none" stroke="rgb(0 0 0 / 0.05)" strokeWidth="1" strokeLinejoin="round" clipPath={`url(#${clip})`} />
        <path d={fill} />
      </svg>
    )
  }
  const d = 'M0 0H8V10C6.4 6.2 3.6 2.6 0 0Z'
  const h = 13
  return (
    <svg viewBox={`0 0 8 ${h}`} width="8" height={h} aria-hidden className={cn('absolute fill-current', foot ? 'bottom-0' : 'top-0', mine ? '-right-[7px] -scale-x-100 text-[var(--chat-out)]' : '-left-[7px] text-[var(--chat-in)]')}>
      <path d={d} />
    </svg>
  )
}

/**
 * Android's tail, traced from the owner's screenshot of WhatsApp (2026-12-04): flat along the bubble's top, a rounded
 * tip 6.85 out (an arc of 2.4), then an edge falling back into the bubble's side 11.4 down. A sharp wedge 6 out and 7
 * down before, which read as a different bubble. One unit is one pixel; the first unit overlaps the bubble.
 */
// Android's in its SVG's units (x = 8 - out past the side, y = down from the top): flat along the top, round the tip
// (an arc of 2.4 about 4.45 out), then the edge falling back into the side, through fewer of the traced points, smooth.
const ANDROID_EDGE: Array<[number, number]> = [[3.55, 0], [2.35, 0.32], [1.47, 1.2], [1.15, 2.4], [1.47, 3.04], [2, 3.81], [2.81, 4.57], [3.42, 5.33], [4.02, 6.09], [4.64, 6.85], [5.21, 7.61], [5.89, 8.37], [6.66, 9.13], [7.25, 9.89], [7.71, 10.66], [8, 11.4]]
const ANDROID_TAIL = `M9 0L3.55 0${smoothThrough(ANDROID_EDGE, [4.55, 0], [8.3, 12])}L9 11.4Z`
// Its shadow: the same shape stopping at the bubble's side, drawn 1 lower. Drawn as a shape, not a blurred filter,
// whose blur showed as a faint seam where the tail meets the bubble.
const ANDROID_TAIL_SHADOW = `M8 0L3.55 0${smoothThrough(ANDROID_EDGE, [4.55, 0], [8.3, 12])}Z`
function AndroidTail({ mine }: { mine: boolean }) {
  return (
    <svg viewBox="0 0 9 11.4" width="9" height="11.4" aria-hidden className={cn('absolute top-0 overflow-visible fill-current', mine ? '-right-[8px] -scale-x-100 text-[var(--chat-out)]' : '-left-[8px] text-[var(--chat-in)]')}>
      <path d={ANDROID_TAIL_SHADOW} transform="translate(0 1)" fill="#000" opacity=".05" />
      <path d={ANDROID_TAIL} />
    </svg>
  )
}

/**
 * WhatsApp Web's tail, read from its page (2026-12-04): 8 by 13 beside the bubble's squared corner, its outer end
 * rounded, with a copy 1 lower in black at 13% as its shadow, matching the bubble's own.
 */
function WebTail({ mine }: { mine: boolean }) {
  return (
    <svg viewBox="0 0 8 13" width="8" height="13" aria-hidden className={cn('absolute top-0', mine ? '-right-[8px] -scale-x-100 text-[var(--chat-out)]' : '-left-[8px] text-[var(--chat-in)]')}>
      <path d="M1.533 3.568L8 12.193V1H2.812C1.042 1 .474 2.156 1.533 3.568z" fill="#000" opacity=".13" />
      <path d="M1.533 2.568L8 11.193V0H2.812C1.042 0 .474 1.156 1.533 2.568z" fill="currentColor" />
    </svg>
  )
}

/** The share shortcut's arrow on an iPhone: a filled arrow turning up and to the right, as WhatsApp's. */
function ShareArrow() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden className="fill-current">
      <path d="M13.2 4.6c-.5-.4-1.2 0-1.2.6v3.3C6.6 9 3.6 12.9 3 18.6c0 .5.6.8 1 .4 2.1-2.7 4.6-3.9 8-4v3.5c0 .6.7 1 1.2.6l7.4-6.4c.4-.3.4-.9 0-1.2z" />
    </svg>
  )
}

/**
 * A group sender's slot of eight: Impulse its own; members the others in the order they joined, so no two in a
 * small group share a colour (the chat passes that order); anyone else one by their id.
 */
const MEMBER_SLOTS = [0, 1, 3, 4, 5, 6, 7]
export function memberSlots(ids: string[]): (from: string) => number {
  return (from) => {
    const i = ids.indexOf(from)
    return from === 'impulse' ? 2 : i >= 0 ? MEMBER_SLOTS[i % MEMBER_SLOTS.length]! : senderSlot(from)
  }
}
function senderSlot(from: string): number {
  if (from === 'impulse') return 2
  let h = 0
  for (const c of from) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h % 8
}

/** A group sender's round picture: Impulse's, or their first letter, dark on a pastel of their colour as WhatsApp draws it. */
/**
 * The person's own picture in their voice notes and reactions: the app keeps no photo, so the first letter of their
 * name on a warm circle, as a group member's picture is drawn (the owner did not like a grey figure, 2026-12-04).
 */
export function MyFace() {
  const name = useQueryClient().getQueryData<Me>(['me'])?.user?.name?.trim() || 'You'
  return (
    <span className="flex size-full items-center justify-center rounded-full text-[18px] font-semibold" style={{ color: 'var(--chat-sender-ink-1)', background: 'var(--chat-sender-bg-1)' }}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}
export function SenderPicture({ from, name, n }: { from: string; name: string; n: number }) {
  if (from === 'impulse') return <ImpulseAvatar className="size-full" />
  return (
    <span className="flex size-full items-center justify-center rounded-full text-[15px] font-medium" style={{ color: `var(--chat-sender-ink-${n})`, background: `var(--chat-sender-bg-${n})` }}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}

/** The quoted message this one answers: a bar, the name in bold, a few lines of it. Tapping jumps to it. */
function Quote({ r, onJump, names, group, slot, mine, top }: { r: NonNullable<ChatItem['reply']>; onJump: (id: string) => void; names: (from: string) => string; group?: boolean; slot: (from: string) => number; mine?: boolean; /** First in the block: it takes the block's top too. */ top?: boolean }) {
  const me = r.from === 'me'
  // WhatsApp's quote (the owner, 2026-12-04): a panel a shade darker than the bubble, 4px in from its edges, with a
  // bar and the name in the quoted sender's colour. Yours in the read ticks' blue, Impulse's in its own colour, a
  // group member's in theirs.
  const colour = me ? 'var(--chat-quote-me)' : `var(--chat-sender-${group ? slot(r.from) : 2})`
  const ios = habits() === 'ios'
  return (
    // On an iPhone, WhatsApp's measured on the owner's screenshots (2026-12-04): corners of 10, 8.5 below a sender's
    // name, the name's capitals 13 inside the top, the words 14 on lines of 18 (three at most) in a dark grey, 10 at
    // the foot, and 7 to the message's own words.
    <button type="button" onClick={(e) => (e.stopPropagation(), onJump(r.id))} className={cn('-mx-[calc(var(--bx)_-_var(--qi))] flex w-[calc(100%_+_2*var(--bx)_-_2*var(--qi))] overflow-hidden text-left', ios ? 'mb-[7px] rounded-[calc(var(--br)_-_var(--qi))]' : 'mb-1.5 rounded-[7px]', top ? '-mt-[calc(var(--by)_-_var(--qi))]' : ios ? 'mt-[8.5px]' : 'mt-0.5', mine ? 'bg-[var(--chat-card-panel-out)]' : 'bg-black/[0.04] dark:bg-white/[0.06]')}>
      <span className="w-1 shrink-0" style={{ background: colour }} />
      <span className={cn('min-w-0', ios ? 'pb-[10px] pl-[11px] pr-2.5 pt-[8.5px]' : 'px-2.5 py-1.5')}>
        <span className={cn('block font-semibold', ios ? 'text-[15px] leading-[20px]' : 'text-[13px] leading-[1.35]')} style={{ color: colour }}>{names(r.from)}</span>
        <span className={cn('line-clamp-3', ios ? 'mt-[2.5px] text-[14px] leading-[18px]' : 'text-[13px] leading-snug', mine ? 'text-[var(--chat-quote-ink-out)]' : 'text-[var(--chat-quote-ink)]')}>{r.text}</span>
      </span>
    </button>
  )
}

/**
 * Apple's emoji (iPhone, iPad, Mac) are drawn taller than Android's at the same size: at 15 pixels the thumbs-up was 19
 * tall in a reaction 24 high and nearly touched its edges (the owner's iPhone, 2026-12-04). At 13 they leave the room
 * WhatsApp leaves, as Android's do at 15. Apple draws them partly below the line they sit on, so a centred line left
 * the thumbs-up low (about 4 above it and 2 below): it is lifted by a pixel.
 */
const APPLE_EMOJI = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)

export interface BubbleProps {
  item: ChatItem
  first: boolean
  last?: boolean
  label?: string
  status?: Status
  find?: string
  group?: boolean
  /** The chat it is in (`impulse` or a group's id), for the voice player. */
  thread?: string
  names: (from: string) => string
  /** A group sender's colour slot, from the members' order (memberSlots). */
  slot?: (from: string) => number
  onOpenMedia: (f: ChatFile) => void
  onJump: (id: string) => void
  /** Reacting from the block itself: an empty emoji takes yours back. */
  onReact?: (item: ChatItem, emoji: string) => void
  /** The reaction pill tapped: who reacted (components/chat/reactions.tsx). */
  onReactions?: (item: ChatItem) => void
  /** On a computer: the hover arrow opens the actions, the emoji button the reactions, beside the button. */
  onMenu?: (el: HTMLElement, anchor: DOMRect, mode: 'actions' | 'react') => void
  onRetry?: () => void
  onOpenCall?: (item: ChatItem) => void
  onOpenEmail?: (item: ChatItem) => void
  onOpenLocation?: (item: ChatItem) => void
  /** How far a file being sent has got (0 to 1), and how to stop it. */
  progress?: number
  onCancel?: () => void
  /** Offered where the device has a share sheet. */
  onShare?: (item: ChatItem) => void
  /** On a computer, a click on a message's time, ticks or star opens its info, as on WhatsApp Web (the owner); every message has it in Impulse. */
  onInfo?: (item: ChatItem) => void
  highlighted?: boolean
}

/** A call with Impulse, or a line about the conversation: centred, as WhatsApp shows them. */
function CallRow({ item, onOpen, first, group }: { item: ChatItem; onOpen?: (i: ChatItem) => void; first?: boolean; group?: boolean }) {
  const c = item.call!
  const l = callLabel(c)
  const mine = c.theyCalled
  // WhatsApp's (the owner's screenshot, 2026-12-04): a call you made shows its outgoing arrow even unanswered ("No
  // answer"); only a call to you that you missed is red.
  const missed = !c.answered && !mine
  const Icon = missed ? PhoneMissed : mine ? PhoneOutgoing : PhoneIncoming
  return (
    // The same spacing as any message: 4px within one sender's run, 12px where it changes.
    <div data-run={first ? 'start' : 'on'} className={cn(habits() === 'ios' ? (first ? 'mt-[13px]' : 'mt-[4.5px]') : first ? 'mt-3' : 'mt-1', 'flex', habits() === 'ios' && group && !mine ? 'gap-[9px] pl-2 pr-4' : habits() === 'ios' ? 'gap-2 px-4' : habits() === 'web' ? 'gap-2 px-3 sm:px-4 lg:px-[60px]' : 'gap-2 px-3 sm:px-4', mine ? 'justify-end' : 'justify-start')}>
      {/* Lined up with the messages around it: the room their picture takes, which is only in a group. */}
      {mine || !group ? null : <span className="w-[28px] shrink-0" aria-hidden />}
      {/* A bubble with a panel a shade darker inside it, 4px in: a light circle with the call's arrow, the kind of
          call in bold, how it went, and the time at the bottom right. */}
      <button type="button" onClick={() => onOpen?.(item)} className={cn('chat-hover-ring min-w-[15rem] rounded-[var(--br)] p-1 text-left shadow-[var(--chat-bshadow)]', mine ? 'bg-[var(--chat-out)] text-[var(--chat-out-ink)] [--chat-link:var(--chat-link-out)]' : 'bg-[var(--chat-in)] text-[var(--chat-in-ink)]')}>
        <span className={cn('flex items-center gap-3 py-2.5 pl-2.5 pr-3', habits() === 'ios' ? 'rounded-[calc(var(--br)_-_4px)]' : 'rounded-[7px]', mine ? 'bg-[var(--chat-card-panel-out)]' : 'bg-black/[0.05] dark:bg-white/[0.06]')}>
          <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-full', missed ? 'bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] text-bad' : mine ? 'bg-white/15' : 'bg-[var(--chat-surface)] text-[var(--chat-ink)]')}>
            <Icon className="size-[18px]" strokeWidth={2.2} aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold leading-tight">{l.title}</span>
            <span className={cn('mt-0.5 block text-[13.5px]', mine ? 'text-[var(--chat-meta-out)]' : 'text-[var(--chat-meta)]')}>{l.detail}</span>
          </span>
          <span className={cn('self-end whitespace-nowrap text-[length:var(--chat-time)]', mine ? 'text-[var(--chat-meta-out)]' : 'text-[var(--chat-meta)]')}>{timeLabel(item.at)}</span>
        </span>
      </button>
    </div>
  )
}

/** One message. Memoised: the list redraws every few seconds while the chat is open. */
export const Bubble = memo(function Bubble(p: BubbleProps) {
  const { item, first, label, status } = p
  const ios = habits() === 'ios'
  const web = habits() === 'web'
  const slotOf = p.slot ?? senderSlot
  const [open, setOpen] = useState(false)
  const shapeOf = useMeasuredShape(item.files?.length === 1 ? item.files[0] : undefined)
  if (item.kind === 'call') return <CallRow item={item} onOpen={p.onOpenCall} first={first} group={p.group} />
  if (item.kind === 'note')
    return (
      // A note of what happened (a group made, someone joined): room above and below, as WhatsApp gives it, so it
      // never sits against the date over it; on an iPhone in the date pill's look.
      <div className="my-2 flex justify-center px-3">
        {/* WhatsApp's (the owner's group screenshots, 2026-12-04): on a phone a white rounded box with dark words; on a
            computer WhatsApp Web's, read from its page: small muted words on its date chip's colour, its message shadow. */}
        <span className={cn('text-center', web ? 'rounded-[7.5px] bg-[var(--chat-note-web)] px-3 pb-[6px] pt-[5px] text-[12px] leading-[16px] text-[var(--chat-note-web-ink)] shadow-[0_1px_0.5px_rgb(11_20_26/0.13)]' : 'rounded-[8px] bg-[var(--chat-in)] px-3 py-[5px] text-[14px] leading-snug text-[var(--chat-ink)] shadow-[0_1px_1px_rgb(0_0_0/0.06)]')}>{item.text}</span>
      </div>
    )
  const mine = item.from === 'me'
  const files = item.files ?? []
  // What came through Document is a file, even when it is a picture.
  // A single picture sent without its size takes the size it turns out to have, so it shows whole (pictureSize).
  const media = files.filter((f) => !f.doc && (isImage(f) || isVideo(f))).map((f) => (shapeOf && f.url === shapeOf.url ? { ...f, w: shapeOf.w, h: shapeOf.h } : f))
  const docs = files.filter((f) => f.doc || (!isImage(f) && !isVideo(f)))
  const emojiOnly = item.kind === 'text' && !files.length && !item.reply && bigEmoji(item.text)
  const reactions = item.reactions ?? []
  // The small line at the top of the block: in a group the sender's name in their own colour on the first of their
  // run, and a message passed on from another chat says so. The time and ticks are in the bottom corner (Meta).
  const desk = habits() === 'web' && !!p.onMenu && !item.id.startsWith('p:')
  // On a computer the hover arrow is in the block's top right corner (WhatsApp Web's place for it), fading what lies
  // under it as WhatsApp's does; a sender's name keeps room at its end so the arrow never lands on it.
  const openMenu = (mode: 'actions' | 'react') => (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    const el = e.currentTarget.closest('.chat-msg')?.querySelector<HTMLElement>('[data-bubble]')
    if (el) p.onMenu!(el, e.currentTarget.getBoundingClientRect(), mode)
  }
  const reveal = 'opacity-0 transition-opacity duration-150 delay-150 group-hover:opacity-100 focus-visible:opacity-100'
  // WhatsApp Web's (the owner's, measured 2026-12-04, light and dark): a bare chevron, 24, in the text's colour at 60%,
  // 7 from the top and 5 from the right, over a 42 by 27 fade in the bubble's own colour from the corner, so whatever
  // lies under it (the end of the first line, or a short message's time) fades out beneath it.
  const arrow = desk ? (
    <>
      <span aria-hidden className={cn(reveal, 'pointer-events-none absolute right-[5px] top-[5px] z-[1] h-[27px] w-[42px]')} style={{ background: `radial-gradient(at 100% 0%, var(${mine ? '--chat-out' : '--chat-in'}) 60%, transparent 80%)` }} />
      <button type="button" onClick={openMenu('actions')} className={cn(reveal, 'absolute right-[5px] top-[7px] z-[1] flex h-[18px] w-6 items-start justify-center rounded-[4px]', mine ? 'text-[color-mix(in_srgb,var(--chat-out-ink)_60%,transparent)]' : 'text-[color-mix(in_srgb,var(--chat-in-ink)_60%,transparent)]')} aria-label="Message actions">
        <ChevronDown className="size-6 shrink-0" strokeWidth={2} aria-hidden />
      </button>
    </>
  ) : null
  // A member's name over their first message: WhatsApp Web sets it a step lighter (500) than the phones.
  const who = p.group && !mine && first ? <span className={cn('truncate', web ? 'font-medium' : 'font-semibold', ios ? 'text-[15px]' : 'text-[0.8rem]')} style={{ color: `var(--chat-sender-${slotOf(item.from)})` }}>{p.names(item.from)}</span> : null
  const name = who || item.forwarded ? (
    <span className={cn('mb-0.5 flex min-w-0 items-center gap-1.5', ios ? 'leading-[20px]' : 'leading-[1.5]', desk ? 'pr-6' : '')}>
      {who}
      {item.forwarded ? (
        <span className="flex items-center gap-1 text-[12px] italic text-[var(--chat-meta)]">
          <Forward className="size-3" aria-hidden /> Forwarded
        </span>
      ) : null}
    </span>
  ) : null
  const meta = <Meta at={item.at} status={mine ? status : undefined} />
  const metaRow = <MetaRow at={item.at} status={mine ? status : undefined} />
  // The message's own words, shown under what it carries (a message that is only a link with a pictured card shows
  // the card alone, as WhatsApp does).
  const text = !!item.text && !(item.preview?.image && item.text.trim() === item.preview.url)

  let body: ReactNode
  if (emojiOnly) {
    body = (
      <div className="px-1">
        <span className="text-5xl leading-tight">{item.text}</span>
        <span className={cn('mt-0.5 flex', mine ? 'justify-end' : '')}><Meta at={item.at} status={mine ? status : undefined} /></span>
      </div>
    )
  } else if (item.kind === 'voice') {
    body = (
      <div className="w-[18rem] max-w-full">
        {name}
        {item.reply ? <Quote r={item.reply} onJump={p.onJump} names={p.names} group={p.group} slot={slotOf} mine={mine} top={!name} /> : null}
        {item.audio ? <VoicePlayer meta={meta} face={mine ? <MyFace /> : <SenderPicture from={item.from} name={p.names(item.from)} n={slotOf(item.from)} />} src={item.audio.url} mine={mine} waveform={item.audio.waveform} seconds={item.audio.seconds} {...(item.id.startsWith('p:') ? {} : { id: item.id })} thread={p.thread} from={p.names(item.from)} /> : <div className="py-1 text-[13px] italic text-[var(--chat-meta)]">Voice note</div>}
        {item.audio ? null : metaRow}
        {item.text ? <p className="mt-1 whitespace-pre-wrap break-words border-t border-[color-mix(in_srgb,var(--chat-meta)_30%,transparent)] pt-1 text-[13px] leading-snug text-[var(--chat-meta)]">{item.text}</p> : null}
      </div>
    )
  } else if (item.kind === 'location') {
    const l = item.location
    // WhatsApp's (the owner's screenshots, 2026-12-04): the map 3 inside the bubble's edge, as a picture is, in its
    // 1.83 to 1 shape; under it the place's name and address when it has one, and otherwise only the time.
    const named = !!l?.label && l.label !== 'Location'
    body = (
      <div style={{ width: 'calc(256px - 2 * var(--bx) + 6px)' }} className="max-w-full">
        {name}
        {/* A tap opens it full screen. The button lies over the map rather than around it, so the map's credit line
            is not part of its name. */}
        <div className={cn('relative -mx-[calc(var(--bx)_-_3px)] overflow-hidden rounded-[calc(var(--br)-3px)]', name ? 'mt-0.5' : '-mt-[calc(var(--by)_-_3px)]')}>
          {l ? <MapThumb lat={l.lat} lon={l.lon} width={256} height={140} /> : <div className="h-[140px] bg-[var(--chat-press)]" />}
          <button type="button" onClick={(e) => (e.stopPropagation(), l && p.onOpenLocation?.(item))} className="absolute inset-0" aria-label={named ? `Open ${l!.label}` : 'Open location'} />
        </div>
        {named ? (
          <div className="mt-1.5">
            <span className="line-clamp-2 block text-[15px] font-medium leading-snug">{l!.label}</span>
            {l?.address ? <span className="line-clamp-2 block text-[13px] leading-snug text-[var(--chat-meta)]">{l.address}</span> : null}
          </div>
        ) : null}
        {metaRow}
      </div>
    )
  } else if (item.kind === 'email') {
    const long = item.text.length > 280
    body = (
      <div className="w-[20rem] max-w-full">
        {name}
        <div className="mb-1 flex items-center gap-1.5 text-[12.5px] text-[var(--chat-meta)]">
          <Mail className="size-3.5" aria-hidden /> {item.email?.who ? (mine ? `From you to Impulse` : `To ${item.email.who}`) : 'Email'}
        </div>
        <div className="text-[length:var(--chat-text)] font-medium">{item.email?.subject}</div>
        <p className={cn('mt-0.5 whitespace-pre-wrap break-words text-[14px] leading-snug', !open && long ? 'line-clamp-4' : '')}>{item.text}</p>
        {docs.map((f) => <div key={f.url} className="mt-1"><Doc f={f} mine={mine} /></div>)}
        {long ? (
          <button type="button" className="mt-1 text-[13px] font-medium text-[var(--chat-link)]" onClick={(e) => (e.stopPropagation(), setOpen((o) => !o))}>
            {open ? 'Show less' : 'Read more'}
          </button>
        ) : null}
        {metaRow}
      </div>
    )
  } else {
    // On an iPhone a picture with a name over it or words under it runs to the bubble's edges, as WhatsApp's (the
    // owner's screenshots, 2026-12-04); alone in its bubble it keeps the thin rim.
    const flushMedia = ios && !!media.length && !((!name && !item.reply) && !text && !docs.length && !item.preview)
    body = (
      // A bubble with a picture is WhatsApp's width: 289 pt on an iPhone (73.5% of the screen), edge to edge. Never past
      // the message: a message is at most 85% of its row, less with the forward button beside it, so a width taken
      // from the screen ran its card past the edge (the owner's screenshot, 2026-12-04).
      <div className={cn('max-w-full', !media.length && item.preview ? 'w-[20rem]' : '')} style={media.length ? { width: `calc(${pictureSize(media).width}px - 2 * var(--bx)${flushMedia ? '' : ' + 6px'})` } : undefined}>
        {name}
        {item.reply ? <Quote r={item.reply} onJump={p.onJump} names={p.names} group={p.group} slot={slotOf} mine={mine} top={!name} /> : null}
        {media.length ? <Gallery flush={flushMedia} files={media} top={!name && !item.reply} bottom={!text && !docs.length && !item.preview} onOpen={p.onOpenMedia} meta={!text && !docs.length && !item.preview ? <Meta at={item.at} status={mine ? status : undefined} over /> : undefined} sending={status === 'sending' ? <Sending progress={p.progress} onCancel={p.onCancel} dark /> : undefined} /> : null}
        {docs.map((f) => <div key={f.url} className="mb-1"><Doc f={f} mine={mine} sending={status === 'sending' ? <Sending progress={p.progress} onCancel={p.onCancel} /> : undefined} /></div>)}
        {item.preview ? <LinkCard p={item.preview} mine={mine} bleed={!name && !item.reply && !media.length && !docs.length} /> : null}
        {/* A message that is only a link with a pictured card shows the card alone, as WhatsApp does. */}
        {text ? (
          // On an iPhone the lines of text are 22 tall but the paragraph's own is 13: a time that does not fit beside the
          // last line wraps to a line 13 tall, as WhatsApp's (the owner's screenshots, 2026-12-04), not a full one.
          <p className={cn('whitespace-pre-wrap break-words text-[length:var(--chat-text)]', ios ? 'leading-[13px]' : web ? 'leading-[20px]' : 'leading-[18.7px]', media.length && ios ? 'pt-1' : media.length || item.preview ? 'pt-1.5' : '')}>
            <span className={ios ? 'leading-[22px]' : undefined}>
              <Dated.Provider value={datedText(item.text ?? '', new Date(item.at))}>
                <RichText text={item.text} find={p.find} />
              </Dated.Provider>
            </span>
            <Room at={item.at} status={mine ? status : undefined} />
            <Meta at={item.at} status={mine ? status : undefined} corner />
          </p>
        ) : (docs.length || item.preview) ? metaRow : null}
      </div>
    )
  }

  // Reactions as WhatsApp shows them (the owner's screenshots, 2026-12-04): one pill under the block, over its
  // bottom edge by a few pixels, at the left of theirs and the right of mine. Each emoji with its count; a tap on
  // mine takes it back.
  const counted = [...reactions.reduce((m, r) => m.set(r.emoji, { n: (m.get(r.emoji)?.n ?? 0) + 1, me: (m.get(r.emoji)?.me ?? false) || r.from === 'me' }), new Map<string, { n: number; me: boolean }>())]
  const pills = counted.length ? (
    <button
      type="button"
      onClick={(e) => (e.stopPropagation(), p.onReactions?.(item))}
      // WhatsApp's, measured from the owner's Android screenshots (2026-12-04): a holder with round ends in the bubbles'
      // own colour, ringed in the background's, no shadow, 24 tall and a little wider for one emoji, longer for more.
      // It overlaps its message by 1 pixel, 10 in from the message's edge, and leaves 6 before the next message.
      // On an iPhone (the owner's group screenshots, 2026-12-04): over the message's foot by 2.3, 10.5 in from its
      // edge, 24 tall and 34 wide for one emoji, 27 tall when it carries a count. One count for all, as WhatsApp's
      // ("👍🧡 2"), shown once there is more than one reaction.
      className={cn('absolute z-[1] flex items-center justify-center rounded-full bg-[var(--chat-in)] ring-[var(--chat-wall)]', ios ? cn('top-[calc(100%-2.3px)] min-w-[34px] gap-[5px] px-[7.5px] ring-1', reactions.length > 1 ? 'h-[27px]' : 'h-6', mine ? 'right-[10.5px]' : 'left-[10.5px]') : cn('top-[calc(100%-1px)] h-6 min-w-7 gap-0.5 px-1.5 ring-[1.5px]', mine ? 'right-2.5' : 'left-2.5'))}
      aria-label={`Reactions: ${reactions.map((r) => r.emoji).join(' ')}. See who reacted`}
    >
      {counted.map(([emoji]) => (
        <span key={emoji} className={cn('leading-none text-[var(--chat-ink)]', APPLE_EMOJI ? (ios ? '-translate-y-px text-[14px]' : '-translate-y-px text-[13px]') : 'text-[15px]')}>{emoji}</span>
      ))}
      {reactions.length > 1 ? <span className={cn('leading-none tabular-nums text-[var(--chat-meta)]', ios ? 'ml-[2px] text-[15.5px]' : 'ml-0.5 text-[11.5px]')}>{reactions.length}</span> : null}
    </button>
  ) : null
  // Theirs get a picture beside their run, on the side each platform puts it: at its foot on an iPhone, at its top
  // elsewhere. Mine have none.
  // The tail: on an iPhone at the foot of a run's last message, elsewhere at the top of its first.
  const tail = ios ? !!p.last : first
  // Only in a group, as WhatsApp: in a chat with one other, theirs start at the edge as mine do (the owner, 2026-12-04).
  const picture = !mine && p.group ? (
    // WhatsApp's on an iPhone (the owner's group screenshots, 2026-12-04): 28 across, 8 from the screen's edge, the
    // message 45 in.
    <span className={cn('shrink-0 size-[28px]', ios ? 'self-end' : 'self-start')} aria-hidden>
      {/* A voice note shows its sender's picture inside it, as WhatsApp's does: not beside it as well. */}
      {(ios ? p.last : first) && item.kind !== 'voice' ? <SenderPicture from={item.from} name={p.names(item.from)} n={slotOf(item.from)} /> : null}
    </span>
  ) : null

  // On a computer, as WhatsApp Web: hovering a message shows an arrow in its corner (the actions; top left on mine,
  // where it does not cover the time and ticks) and an emoji
  // button beside it (the reactions). They fade in after a moment (Campfire's delay), so passing over the
  // conversation does not flicker.
  const react = desk ? (
    <button type="button" onClick={openMenu('react')} className={cn(reveal, 'chat-hover-ring flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--chat-surface)] text-[var(--chat-ink-soft)] ring-1 ring-[var(--chat-line)]')} aria-label="React">
      <SmilePlus className="size-4" aria-hidden />
    </button>
  ) : null

  return (
    <Starred.Provider value={!!item.starred}>
    <div data-run={first ? 'start' : 'on'} className={cn('chat-msg group flex items-center', ios && picture ? 'gap-[9px] pl-2 pr-4' : ios ? 'gap-2 px-4' : web ? 'gap-2 px-3 sm:px-4 lg:px-[60px]' : 'gap-2 px-3 sm:px-4', mine ? 'flex-row-reverse' : '', // WhatsApp's spacing (the owner's screenshots, 2026-12-04): 4px within one sender's run, 12px where it changes.
      // On an iPhone 13 and 4.5, and with reactions under it 27 to the next message, 36 when the pill has a count.
      ios ? (first ? 'mt-[13px]' : 'mt-[4.5px]') : first ? 'mt-3' : 'mt-1', !counted.length ? '' : !ios ? 'mb-[30px]' : reactions.length > 1 ? 'mb-[36px]' : 'mb-[27px]')}>
      {picture}
      {/* WhatsApp's width: about 79% of the row with no picture beside it, 85% with one. */}
      {/* A photo or video on an iPhone takes 80% of the row, 289 across as WhatsApp's (the owner's screenshot). */}
      <div data-bubble onClick={p.onInfo ? (e) => (e.target as HTMLElement).closest('[data-meta]') && (e.stopPropagation(), p.onInfo!(item)) : undefined} className={cn('relative min-w-0', p.onInfo ? '[&_[data-meta]]:cursor-pointer' : '', web ? 'max-w-[65%]' : picture ? 'max-w-[min(80ch,85%)]' : ios && media.length ? 'max-w-[min(80ch,80.1%)]' : 'max-w-[min(80ch,79%)]')}>
        {label ? <div data-chan className={cn('mb-0.5 px-1 text-[11.5px] font-medium text-[var(--chat-meta)]', mine ? 'text-right' : '')}>{label === 'Email' ? 'Email' : `On ${label}`}</div> : null}
        {emojiOnly ? (
          <>
            {body}
            {pills}
          </>
        ) : (
          <div
            className={cn(
              // The inner spacing, which pictures, cards and quotes reach out to: WhatsApp's on an iPhone, measured on
              // the owner's screenshots (2026-12-04), 13 across, 6.5 at the top and 10 at the foot (the first line's
              // capitals 11 below the top, a one-line message 38.5 tall); elsewhere a little roomier.
              'relative isolate px-[var(--bx)] pt-[var(--by)] pb-[var(--bb)] shadow-[var(--chat-bshadow)]',
              // On a computer WhatsApp Web's: corners of 7.5, the words 9 in and 6 down, a one-line message 34 tall.
              ios ? 'rounded-[var(--br)] [--bx:13px] [--by:6.5px] [--bb:10px]' : web ? 'rounded-[var(--br)] [--bx:9px] [--by:6px] [--bb:8px]' : 'rounded-[var(--br)] [--bx:10.5px] [--mx:10.2px] [--mb:5.2px] [--by:6.6px] [--bb:7.5px]',
              tail && !ios ? (mine ? 'rounded-tr-none' : 'rounded-tl-none') : '',
              mine ? 'bg-[var(--chat-out)] text-[var(--chat-out-ink)] [--chat-link:var(--chat-link-out)]' : 'bg-[var(--chat-in)] text-[var(--chat-in-ink)]',
              status === 'failed' ? 'chat-wiggle opacity-60 outline-dashed outline-1 outline-offset-2 outline-[var(--color-danger)]' : '',
              p.highlighted ? 'chat-found' : '',
            )}
          >
            {tail ? <Tail mine={mine} foot={ios} /> : null}
            {arrow}
            {body}
            {pills}
          </div>
        )}
        {status === 'failed' ? (
          <button type="button" onClick={p.onRetry} className={cn('mt-1 flex w-full items-center gap-1 text-xs text-bad', mine ? 'justify-end' : '')}>
            Not sent. Tap to try again.
          </button>
        ) : null}
      </div>
      {react}
      {/* The shortcut beside a picture, a video or a link: pass it on with the phone's own share sheet. */}
      {p.onShare && (media.length || item.preview) && status !== 'sending' && status !== 'failed' ? (
        <button type="button" onClick={(e) => (e.stopPropagation(), p.onShare!(item))} className="chat-hover-ring flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--chat-share)] text-[var(--chat-share-ink)]" aria-label="Share">
          {ios ? <ShareArrow /> : <Forward className="size-[17px]" />}
        </button>
      ) : null}
    </div>
    </Starred.Provider>
  )
})



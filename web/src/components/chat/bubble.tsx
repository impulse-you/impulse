// One thing in the conversation, drawn as WhatsApp draws it: bubbles with a tail on the first of a run, the
// time and ticks inside, pictures in a grid, documents as rows, voice notes as a player, calls and notes as
// centred rows. Only how it looks lives here; what happens on a tap is passed in.
import { createContext, memo, useContext, useState, type ReactNode } from 'react'
import { Clock, Download, Forward, Link as LinkIcon, Link2, Mail, X, MapPin, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Play, RotateCcw, Star } from 'lucide-react'
import { bigEmoji, blocksOf, callLabel, fileType, hostOf, href, isImage, isVideo, linkify, mapLink, size, styled, timeLabel, type ChatFile, type ChatItem } from '@/lib/chat'
import { VoicePlayer } from '@/components/chat/voice'
import { MapThumb } from '@/components/chat/map'
import { cn } from '@/lib/utils'
import { ImpulseAvatar } from '@/components/chat/wa-icons'
import { look } from '@/lib/look'
import { isWarm } from '@/lib/warm'

/**
 * How a picture in a bubble is loaded. One already decoded (lib/warm.ts) is drawn in the same frame as the bubble,
 * as WhatsApp draws it; any other loads when it nears the screen and is decoded off the main thread.
 */
const drawn = (url: string) => (isWarm(url) ? ({ loading: 'eager', decoding: 'sync' } as const) : ({ loading: 'lazy', decoding: 'async' } as const))

export type Status = 'sending' | 'failed' | 'sent' | 'read'

/** The tail of a run's bubble: at the top of the first on Android and the web, at the bottom of the last on an iPhone. */
function Tail({ mine }: { mine: boolean }) {
  if (look() === 'ios')
    return (
      <svg aria-hidden viewBox="0 0 12 16" width="12" height="16" className={cn('absolute bottom-0', mine ? '-right-[5px] text-[var(--chat-out)]' : '-left-[5px] text-[var(--chat-in)]')}>
        {mine ? <path fill="currentColor" d="M0 3 L0 16 L12 16 C6 15 2 11 0 3 Z" /> : <path fill="currentColor" d="M12 3 L12 16 L0 16 C6 15 10 11 12 3 Z" />}
      </svg>
    )
  return (
    <svg aria-hidden viewBox="0 0 8 13" width="8" height="13" className={cn('absolute top-0', mine ? '-right-2 text-[var(--chat-out)]' : '-left-2 text-[var(--chat-in)]')}>
      {mine ? <path fill="currentColor" d="M5.188 1H0v11.193l6.467-8.625C7.526 2.156 6.958 1 5.188 1z" /> : <path fill="currentColor" d="M2.812 1H8v11.193L1.533 3.568C.474 2.156 1.042 1 2.812 1z" />}
    </svg>
  )
}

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

/**
 * The time (and ticks) in the bottom corner of a bubble, as WhatsApp places it: `corner` pins it to the
 * bubble's corner (the text leaves room for it with a spacer), `over` sits it on a picture, and otherwise it
 * is a row of its own.
 */
/** Whether the message being drawn is starred: its time then carries a small star, as in WhatsApp. */
const Starred = createContext(false)
function Meta({ at, status, over, corner }: { at: string; status?: Status; over?: boolean; corner?: boolean }) {
  const starred = useContext(Starred)
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap text-[length:var(--chat-time)] leading-none', over ? 'absolute bottom-1.5 right-2 rounded-full bg-black/35 px-1.5 py-1 text-white' : corner ? (look() === 'ios' ? 'absolute bottom-[5.67px] right-[12.67px]' : 'absolute bottom-1.5 right-2') : 'ml-auto pl-2', over ? '' : status ? 'text-[var(--chat-meta-out)]' : 'text-[var(--chat-meta-in)]')}>
      {starred ? <Star className="size-2.5 fill-current" aria-label="Starred" /> : null}
      {timeLabel(at)}
      {status ? <Ticks status={status} /> : null}
    </span>
  )
}
/** Room at the end of the text for the time pinned in the corner, so the last line never runs under it. */
const Room = ({ ticks }: { ticks: boolean }) => {
  const starred = useContext(Starred)
  return <span aria-hidden className={cn('inline-block h-3 align-baseline', ticks ? (starred ? 'w-[5.8rem]' : 'w-[4.9rem]') : starred ? 'w-[4.5rem]' : 'w-[3.6rem]')} />
}

/** Text as WhatsApp shows it: *bold*, _italic_, ~strike~, `code`, and links that can be tapped. */
function Inline({ text, find }: { text: string; find?: string }) {
  const mark = (s: string, key: string): ReactNode => {
    if (!find) return s
    const at = s.toLowerCase().indexOf(find.toLowerCase())
    if (at < 0) return s
    return (
      <span key={key}>
        {s.slice(0, at)}
        <mark className="rounded bg-[#ffd279] text-ink">{s.slice(at, at + find.length)}</mark>
        {mark(s.slice(at + find.length), key + 'm')}
      </span>
    )
  }
  return (
    <>
      {linkify(text).map((p, i) =>
        'link' in p ? (
          <a key={i} href={href(p.link)} target="_blank" rel="noopener noreferrer" className="break-all text-[var(--chat-link)] underline-offset-2 hover:underline" onClick={(e) => e.stopPropagation()}>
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
          <span key={i} className="flex">
            <span className="min-w-[1.5em] shrink-0 pr-1 tabular-nums">{b.marker}</span>
            <span className="min-w-0 flex-1">
              <Inline text={b.text} find={find} />
            </span>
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
function Gallery({ files, onOpen, meta, sending }: { files: ChatFile[]; onOpen: (f: ChatFile) => void; meta?: ReactNode; sending?: ReactNode }) {
  const shown = files.slice(0, 4)
  const extra = files.length - 4
  const one = files.length === 1
  // One picture keeps its own shape, within what a bubble allows (WhatsApp shows nothing taller than 4:5 or wider than 16:9 whole).
  const ratio = one && files[0]!.w && files[0]!.h ? Math.max(0.8, Math.min(1.78, files[0]!.w / files[0]!.h)) : undefined
  return (
    <div className={cn('relative overflow-hidden rounded-[10px]', one ? '' : 'grid grid-cols-2 gap-0.5')}>
      {shown.map((f, i) => (
        <button
          key={f.url}
          type="button"
          data-media={f.url}
          onClick={(e) => (e.stopPropagation(), onOpen(f))}
          className={cn('relative block overflow-hidden bg-[var(--chat-press-strong)] bg-cover bg-center', one ? 'w-full sm:w-72' : 'aspect-square w-full', one && !ratio ? 'aspect-[4/5] max-h-80' : '', files.length === 3 && i === 0 ? 'col-span-2 aspect-[2/1]' : '')}
          style={{ ...(one && ratio ? { aspectRatio: String(ratio) } : {}), ...(f.thumb ? { backgroundImage: `url(${f.thumb})` } : {}) }}
          aria-label={isVideo(f) ? 'Play video' : 'Open photo'}
        >
          {/* The tiny preview, blurred, holds the place until the picture itself is here. */}
          {f.thumb ? <span className="absolute inset-0 backdrop-blur-md" aria-hidden /> : null}
          {isVideo(f) ? (
            <>
              {/* Its first frame as a picture; a video sent before that was kept is drawn by the phone itself. */}
              {f.poster ? <img src={f.poster} alt="" {...drawn(f.poster)} draggable={false} className="relative size-full object-cover" /> : <video src={`${f.url}#t=0.1`} preload="metadata" muted playsInline className="relative size-full object-cover" />}
              <span className="absolute inset-0 m-auto flex size-12 items-center justify-center rounded-full bg-black/45 text-white">
                <Play className="size-6 fill-current" aria-hidden />
              </span>
              {f.seconds ? <span className="absolute bottom-1.5 left-2 rounded bg-black/40 px-1 text-[11px] text-white">{Math.floor(f.seconds / 60)}:{String(f.seconds % 60).padStart(2, '0')}</span> : null}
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

/** The colour WhatsApp gives a document's icon, by what kind it is. */
const DOC_COLOUR: Record<string, string> = { PDF: '#e5534b', DOC: '#2b7cd3', DOCX: '#2b7cd3', XLS: '#1f9d55', XLSX: '#1f9d55', CSV: '#1f9d55', PPT: '#e0762f', PPTX: '#e0762f', ZIP: '#8a6d3b', TXT: '#6b7280', MP3: '#8b5cf6', M4A: '#8b5cf6', WAV: '#8b5cf6' }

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

/** A document: an icon in its kind's colour, its name, type and size; tapping opens it. */
function Doc({ f, mine, sending }: { f: ChatFile; mine: boolean; sending?: ReactNode }) {
  const kind = fileType(f)
  return (
    <a href={sending ? undefined : f.url} target="_blank" rel="noopener noreferrer" download={f.name} onClick={(e) => e.stopPropagation()} className={cn('flex min-w-56 items-center gap-3 rounded-[10px] p-2.5', mine ? 'bg-black/[0.07]' : 'bg-[var(--chat-sheet)]')}>
      <span className="relative flex h-11 w-9 shrink-0 items-end justify-center rounded-[5px] pb-1 text-[9px] font-bold text-white" style={{ background: DOC_COLOUR[kind] ?? '#7b8a97' }}>
        <span className="absolute right-0 top-0 size-2.5 rounded-bl-[4px] bg-[var(--chat-surface)]/45" aria-hidden />
        {kind}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 block break-all text-[15px] leading-snug">{f.name ?? 'Document'}</span>
        <span className="block text-xs text-[var(--chat-meta)]">
          {kind}
          {f.size ? ` · ${size(f.size)}` : ''}
        </span>
      </span>
      {sending ?? <Download className="size-5 shrink-0 text-[var(--chat-meta)]" aria-label="Download" />}
    </a>
  )
}

/** The card over a message with a link, as WhatsApp draws it: the picture at the left, the title, and the site. */
/**
 * A link's card, as WhatsApp draws it in a message: the page's picture large across the top, then the title, a
 * few lines of its description, and its address with a link icon.
 */
function LinkCard({ p, mine, bleed, ios }: { p: NonNullable<ChatItem['preview']>; mine: boolean; bleed?: boolean; ios?: boolean }) {
  if (bleed && p.image) {
    // A pictured card as WhatsApp draws it (the owner's screenshot at 3x, 2026-12-03): edge to edge in the bubble,
    // the picture taking the bubble's own top corners, then a panel a shade darker than the bubble across its
    // whole width, with the title, up to four lines of description and the site under a link mark.
    return (
      <a href={p.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className={cn('-mt-1.5 block overflow-hidden', ios ? '-mx-3 rounded-t-[18px]' : '-mx-2 rounded-t-lg')}>
        <img src={p.image} alt="" {...drawn(p.image)} draggable={false} className="block aspect-[1.91/1] w-full bg-black/10 object-cover" />
        {/* Sizes set so each line holds what WhatsApp's holds; spacing measured from the title's and the
            lines' capitals: panel 13.3 pt above the title, 22.7 to the description, 19 a line, 31.7 to the site,
            13.3 below it. */}
        <span className={cn('block px-2.5 pb-[9.5px] pt-[9.5px]', mine ? 'bg-[var(--chat-card-panel-out,rgb(0_0_0/0.035))]' : 'bg-black/[0.04]')}>
          <span className={cn('line-clamp-2 block font-semibold leading-[18px]', ios ? 'text-[13px]' : 'text-[13.5px]', mine ? 'text-[var(--chat-card-ink-out,var(--chat-ink))]' : 'text-[var(--chat-ink)]')}>{p.title}</span>
          {p.description ? <span className={cn('mt-[4.2px] line-clamp-4 block leading-[19px]', ios ? 'text-[13px]' : 'text-[13.3px]', mine ? 'text-[var(--chat-card-meta-out,var(--chat-meta-out))]' : 'text-[var(--chat-meta)]')}>{p.description}</span> : null}
          <span className={cn('mt-[13.6px] flex items-center gap-2 truncate leading-[17px]', ios ? 'text-[13px]' : 'text-[12.9px]', mine ? 'text-[var(--chat-card-ink-out,var(--chat-ink))]' : 'text-[var(--chat-ink)]')}>
            <LinkIcon className="size-[11px] shrink-0" strokeWidth={2.4} aria-hidden /> {hostOf(p.url)}
          </span>
        </span>
      </a>
    )
  }
  return (
    <a href={p.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className={cn('mb-1 block overflow-hidden rounded-[8px]', mine ? 'bg-black/[0.08]' : 'bg-[var(--chat-sheet)]')}>
      {p.image ? <img src={p.image} alt="" {...drawn(p.image)} draggable={false} className="block aspect-[1.91/1] w-full bg-black/10 object-cover" /> : null}
      <span className="block px-2.5 pb-2 pt-1.5">
        <span className="line-clamp-2 block text-[14px] font-semibold leading-snug">{p.title}</span>
        {p.description ? <span className="mt-0.5 line-clamp-3 block text-[13px] leading-snug text-[var(--chat-meta)]">{p.description}</span> : null}
        <span className="mt-1 flex items-center gap-1 truncate text-[12.5px] text-[var(--chat-meta)]">
          <Link2 className="size-3.5 shrink-0" aria-hidden /> {hostOf(p.url)}
        </span>
      </span>
    </a>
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
function SenderPicture({ from, name, n }: { from: string; name: string; n: number }) {
  if (from === 'impulse') return <ImpulseAvatar className="size-full" />
  return (
    <span className="flex size-full items-center justify-center rounded-full text-[15px] font-medium" style={{ color: `var(--chat-sender-ink-${n})`, background: `var(--chat-sender-bg-${n})` }}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}

/** The quoted strip of the message this one answers; tapping jumps to it. */
function Quote({ r, onJump, names, group, slot }: { r: NonNullable<ChatItem['reply']>; onJump: (id: string) => void; names: (from: string) => string; group?: boolean; slot: (from: string) => number }) {
  const me = r.from === 'me'
  // In a group the quoted sender keeps their colour: the bar in their name colour, the name in their picture's ink (WhatsApp's).
  const n = group && !me ? slot(r.from) : undefined
  return (
    <button type="button" onClick={(e) => (e.stopPropagation(), onJump(r.id))} className="mb-1 flex w-full overflow-hidden rounded-[10px] bg-black/[0.06] text-left">
      <span className={cn('w-1 shrink-0', n !== undefined ? '' : me ? 'bg-[#1c7ed6]' : 'bg-[#d48a3c]')} style={n !== undefined ? { background: `var(--chat-sender-${n})` } : undefined} />
      <span className="min-w-0 px-2.5 py-1.5">
        <span className={cn('block text-[13.5px] font-semibold', n !== undefined ? '' : me ? 'text-[#1c7ed6]' : 'text-[#b9722a]')} style={n !== undefined ? { color: `var(--chat-sender-ink-${n})` } : undefined}>{names(r.from)}</span>
        <span className="line-clamp-3 block text-[13.5px] leading-snug text-[var(--chat-meta)]">{r.text}</span>
      </span>
    </button>
  )
}

const CHANNEL_COLOUR: Record<string, string> = { WhatsApp: 'text-[#1fa855]', Messages: 'text-[#1a8cff]', Telegram: 'text-[#2aa2dc]', Email: 'text-[#8b5cf6]' }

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
  onRetry?: () => void
  onOpenCall?: (item: ChatItem) => void
  onOpenEmail?: (item: ChatItem) => void
  onOpenLocation?: (item: ChatItem) => void
  /** How far a file being sent has got (0 to 1), and how to stop it. */
  progress?: number
  onCancel?: () => void
  /** Offered where the device has a share sheet. */
  onShare?: (item: ChatItem) => void
  highlighted?: boolean
}

/** A call with Impulse, or a line about the conversation: centred, as WhatsApp shows them. */
function CallRow({ item, onOpen }: { item: ChatItem; onOpen?: (i: ChatItem) => void }) {
  const c = item.call!
  const l = callLabel(c)
  const Icon = !c.answered ? PhoneMissed : c.theyCalled ? PhoneOutgoing : PhoneIncoming
  const mine = c.theyCalled
  return (
    <div className={cn('flex px-3', mine ? 'justify-end' : 'justify-start')}>
      <button type="button" onClick={() => onOpen?.(item)} className={cn('relative flex min-w-56 items-center gap-3 rounded-lg px-3 py-2 text-left shadow-[0_1px_0.5px_rgb(11_20_26/0.13)]', mine ? 'bg-[var(--chat-out)] text-[var(--chat-out-ink)]' : 'bg-[var(--chat-in)]')}>
        <span className={cn('flex size-10 items-center justify-center rounded-full', l.missed ? 'bg-[#ea0038]/15 text-[#ea0038]' : 'bg-[var(--chat-press)] text-[var(--chat-meta)]')}>
          {c.medium === 'app' ? <Phone className="size-5" aria-hidden /> : <Icon className="size-5" aria-hidden />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px]">{l.title}</span>
          <span className="block text-xs text-[var(--chat-meta)]">{l.detail}</span>
        </span>
        <span className="self-end text-[11px] text-[var(--chat-meta)]">{timeLabel(item.at)}</span>
      </button>
    </div>
  )
}

/** One message. Memoised: the list redraws every few seconds while the chat is open. */
export const Bubble = memo(function Bubble(p: BubbleProps) {
  const { item, first, label, status } = p
  const ios = look() === 'ios'
  const slotOf = p.slot ?? senderSlot
  const tail = ios ? !!p.last : first
  const [open, setOpen] = useState(false)
  if (item.kind === 'call') return <CallRow item={item} onOpen={p.onOpenCall} />
  if (item.kind === 'note')
    return (
      // A note of what happened (a group made, someone joined): room above and below, as WhatsApp gives it, so it
      // never sits against the date over it; on an iPhone in the date pill's look.
      <div className="my-2 flex justify-center px-3">
        <span className={look() === 'ios' ? 'rounded-[8px] bg-[var(--chat-note)] px-[9.67px] py-[3px] text-center text-[13px] leading-[17px] text-[var(--chat-meta)] shadow-[0_0.67px_0_rgb(0_0_0/0.05)]' : 'rounded-lg bg-[var(--chat-note)] px-3 py-1.5 text-center text-[12.5px] text-[var(--chat-meta)] shadow-[0_1px_0.5px_rgb(11_20_26/0.13)]'}>{item.text}</span>
      </div>
    )
  const mine = item.from === 'me'
  const files = item.files ?? []
  // What came through Document is a file, even when it is a picture.
  const media = files.filter((f) => !f.doc && (isImage(f) || isVideo(f)))
  const docs = files.filter((f) => f.doc || (!isImage(f) && !isVideo(f)))
  const emojiOnly = item.kind === 'text' && !files.length && !item.reply && bigEmoji(item.text)
  const reactions = item.reactions ?? []
  const meta = <Meta at={item.at} status={mine ? status : undefined} over={!item.text && media.length > 0 && !docs.length} />
  const row = <div className="mt-0.5 flex justify-end"><Meta at={item.at} status={mine ? status : undefined} /></div>
  // In a group, each sender's name in their own colour, as WhatsApp's (the owner's screenshots, 2026-12-03).
  const who = p.group && !mine && first ? <span className={cn('mb-0.5 block font-medium leading-[1.25]', ios ? 'text-[14.5px]' : 'text-[15px]')} style={{ color: `var(--chat-sender-${slotOf(item.from)})` }}>{p.names(item.from)}</span> : null
  // A message passed on from another chat says so above it, as WhatsApp marks one.
  const name = item.forwarded ? (
    <>
      {who}
      <span className="mb-0.5 flex items-center gap-1 text-[12px] italic text-[var(--chat-meta)]">
        <Forward className="size-3" aria-hidden /> Forwarded
      </span>
    </>
  ) : (
    who
  )

  let body: ReactNode
  if (emojiOnly) {
    body = (
      <div className="px-1">
        <span className="text-5xl leading-tight">{item.text}</span>
        <span className="mt-0.5 flex justify-end"><span className="flex rounded-full bg-[var(--chat-note)] px-1.5 py-1"><Meta at={item.at} status={mine ? status : undefined} /></span></span>
      </div>
    )
  } else if (item.kind === 'voice') {
    body = (
      <div className="w-[min(18rem,72vw)]">
        {name}
        {item.reply ? <Quote r={item.reply} onJump={p.onJump} names={p.names} group={p.group} slot={slotOf} /> : null}
        {item.audio ? <VoicePlayer src={item.audio.url} mine={mine} waveform={item.audio.waveform} seconds={item.audio.seconds} {...(item.id.startsWith('p:') ? {} : { id: item.id })} thread={p.thread} from={p.names(item.from)} who={item.from === 'impulse' ? 'impulse' : 'person'} /> : <div className="py-1 text-[13px] italic text-[var(--chat-meta)]">Voice note</div>}
        {item.text ? <p className="mt-1 whitespace-pre-wrap break-words border-t border-[var(--chat-line)] pt-1 text-[13px] leading-snug text-[var(--chat-meta)]">{item.text}</p> : null}
        {row}
      </div>
    )
  } else if (item.kind === 'location') {
    const l = item.location
    body = (
      <div className="w-64">
        {name}
        {/* The map, then the place by name as WhatsApp writes it; a tap opens it full screen. */}
        <button type="button" onClick={(e) => (e.stopPropagation(), l && p.onOpenLocation?.(item))} className="block w-full overflow-hidden rounded-[10px] text-left" aria-label="Open location">
          {l ? <MapThumb lat={l.lat} lon={l.lon} width={256} height={144} /> : <div className="h-36 bg-[#dfe7d5]" />}
        </button>
        <div className="mt-1 flex items-end gap-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-medium">{l?.label ?? 'Location'}</span>
            {l?.address ? <span className="line-clamp-2 block text-[13px] leading-snug text-[var(--chat-meta)]">{l.address}</span> : null}
          </span>
          <Meta at={item.at} status={mine ? status : undefined} />
        </div>
      </div>
    )
  } else if (item.kind === 'email') {
    const long = item.text.length > 280
    body = (
      <div className="w-[min(20rem,75vw)]">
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
        {row}
      </div>
    )
  } else {
    body = (
      // A bubble with a picture is WhatsApp's width: 289 pt on an iPhone (73.5% of the screen), edge to edge.
      <div className={cn(media.length ? 'w-[min(18rem,72vw)]' : item.preview?.image ? (ios ? 'w-[min(265px,calc(73.5vw-24px))]' : 'w-[min(273px,calc(73.5vw-16px))]') : 'max-w-full')}>
        {name}
        {item.reply ? <Quote r={item.reply} onJump={p.onJump} names={p.names} group={p.group} slot={slotOf} /> : null}
        {media.length ? <Gallery files={media} onOpen={p.onOpenMedia} meta={!item.text && !docs.length ? meta : undefined} sending={status === 'sending' ? <Sending progress={p.progress} onCancel={p.onCancel} dark /> : undefined} /> : null}
        {docs.map((f) => <div key={f.url} className="mb-1"><Doc f={f} mine={mine} sending={status === 'sending' ? <Sending progress={p.progress} onCancel={p.onCancel} /> : undefined} /></div>)}
        {item.preview ? <LinkCard p={item.preview} mine={mine} ios={ios} bleed={!name && !item.reply && !media.length && !docs.length && !(p.group && !mine && first)} /> : null}
        {/* A message that is only a link with a pictured card shows the card alone, as WhatsApp does. */}
        {item.text && !(item.preview?.image && item.text.trim() === item.preview.url) ? (
          <p className={cn('whitespace-pre-wrap break-words text-[length:var(--chat-text)]', ios ? 'leading-[22px]' : 'leading-[1.3]', media.length ? 'px-1 pt-1' : '')}>
            <RichText text={item.text} find={p.find} />
            <Room ticks={mine} />
            <Meta at={item.at} status={mine ? status : undefined} corner />
          </p>
        ) : item.preview?.image && !docs.length ? <div className="mt-[10px] flex justify-end"><Meta at={item.at} status={mine ? status : undefined} /></div> : docs.length || item.preview ? row : null}
      </div>
    )
  }

  return (
    <Starred.Provider value={!!item.starred}>
    <div className={cn('flex items-center gap-2', ios ? 'px-[16.33px]' : p.group && !mine ? 'pl-2 pr-3' : 'px-3', mine ? 'flex-row-reverse' : '', first ? 'mt-2' : 'mt-0.5', reactions.length ? 'mb-[26px]' : '')}>
      {/* In a group, the sender's picture beside their run: at its top on Android, at its foot on an iPhone, as WhatsApp. */}
      {p.group && !mine ? (
        <span className={cn('shrink-0', ios ? 'size-[30px] self-end' : 'size-[28px] self-start')} aria-hidden>
          {(ios ? p.last : first) ? <SenderPicture from={item.from} name={p.names(item.from)} n={slotOf(item.from)} /> : null}
        </span>
      ) : null}
      {/* A text bubble on an iPhone is at most WhatsApp's 276.7 pt (70.4% of the screen); a picture's is wider. */}
      <div data-bubble className={cn('relative', ios && item.kind === 'text' && !item.files?.length && !item.preview?.image ? 'max-w-[70.4vw]' : 'max-w-[85%] sm:max-w-[65%]', p.highlighted ? 'animate-[chat-flash_1.2s_ease-out]' : '')}>
        {label ? <div className={cn('mb-0.5 px-1 text-[11px] font-medium', mine ? 'text-right' : '', CHANNEL_COLOUR[label] ?? 'text-[var(--chat-meta)]')}>{label === 'Email' ? 'Email' : `On ${label}`}</div> : null}
        {emojiOnly ? (
          body
        ) : (
          <div className={cn('relative px-2 pb-1.5 pt-1.5', ios ? 'rounded-[19.33px] px-[12.33px] pt-[6.5px] shadow-[0_0.67px_0_rgb(0_0_0/0.052)]' : 'rounded-lg shadow-[0_1px_0.5px_rgb(11_20_26/0.13)]', mine ? 'bg-[var(--chat-out)] text-[var(--chat-out-ink)]' : 'bg-[var(--chat-in)]', tail ? (ios ? (mine ? 'rounded-br-[5px]' : 'rounded-bl-[5px]') : mine ? 'rounded-tr-none' : 'rounded-tl-none') : '', media.length && !item.text ? 'p-1' : '')}>
            {tail ? <Tail mine={mine} /> : null}
            {body}
          </div>
        )}
        {status === 'failed' ? (
          <button type="button" onClick={p.onRetry} className="mt-1 flex items-center gap-1 text-xs text-bad">
            Not sent. Tap to try again.
          </button>
        ) : null}
        {reactions.length ? (
          <span className={cn('absolute -bottom-[22px] z-[1] flex items-center gap-0.5 rounded-full border border-[var(--chat-bg)] bg-[var(--chat-float)] px-1.5 py-0.5 text-sm shadow-sm', mine ? 'right-2' : 'left-2')} aria-label={`Reactions: ${reactions.map((r) => r.emoji).join(' ')}`}>
            {reactions.map((r, i) => <span key={i}>{r.emoji}</span>)}
          </span>
        ) : null}
      </div>
      {/* WhatsApp's shortcut beside a picture, a video or a link: pass it on with the phone's own share sheet. */}
      {p.onShare && (media.length || item.preview) && status !== 'sending' && status !== 'failed' ? (
        <button type="button" onClick={(e) => (e.stopPropagation(), p.onShare!(item))} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--chat-share)] text-[var(--chat-share-ink)]" aria-label="Share">
          {ios ? <ShareArrow /> : <Forward className="size-[18px]" />}
        </button>
      ) : null}
    </div>
    </Starred.Provider>
  )
})



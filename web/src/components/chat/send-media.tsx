// The screen between choosing photos, videos or documents and sending them, as WhatsApp shows it: the item
// full screen on black, a swipe sideways for the next one, a strip of all of them with add and remove, a
// caption, and the round green Send. A file too big to send is said so here, before anything is uploaded.
import { MaterialSend } from '@/components/chat/wa-icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, Plus, Trash2, X } from 'lucide-react'
import { fileType, size } from '@/lib/chat'
import { gesture } from '@/lib/gesture'
import { hapticTap } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { MAX_ITEMS, MAX_MB, take } from '../../../../shared/attach.ts'

// The largest file, and the most items in one message, are the app's too (shared/attach.ts).
export { MAX_MB }

const isPhoto = (f: File) => /^image\//.test(f.type)
const isVideo = (f: File) => /^video\//.test(f.type)

export function SendMedia({ files, document: asDocument, to, onSend, onClose }: { files: File[]; document?: boolean; to: string; onSend: (caption: string, files: File[], asDocument: boolean) => void; onClose: () => void }) {
  const [list, setList] = useState(files)
  const [at, setAt] = useState(0)
  const [caption, setCaption] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLInputElement>(null)
  const urls = useMemo(() => list.map((f) => URL.createObjectURL(f)), [list])
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls])
  const big = list.filter((x) => x.size > MAX_MB * 1024 * 1024)
  const f = list[Math.min(at, list.length - 1)]
  const index = Math.min(at, list.length - 1)

  // The items lie side by side on a track. A swipe drags the track with the finger, so the next one slides in beside
  // it, and on release it settles on the nearest (or the next, for a quick flick), as WhatsApp's do. Past the first or
  // the last the track gives only a little.
  useEffect(() => {
    const el = stage.current
    if (!el || list.length < 2) return
    const track = el.firstElementChild as HTMLElement | null
    if (!track) return
    return gesture(el, {
      axis: 'x',
      onMove: (d) => {
        const edge = (index === 0 && d.dx > 0) || (index === list.length - 1 && d.dx < 0)
        track.style.transition = 'none'
        track.style.transform = `translate3d(calc(${-index * 100}% + ${edge ? d.dx / 3 : d.dx}px), 0, 0)`
      },
      onEnd: (d) => {
        const w = el.clientWidth || 1
        const go = d.dx < -w / 3 || d.vx < -0.4 ? 1 : d.dx > w / 3 || d.vx > 0.4 ? -1 : 0
        const next = Math.max(0, Math.min(list.length - 1, index + go))
        track.style.transition = ''
        track.style.transform = `translate3d(${-next * 100}%, 0, 0)`
        if (next !== index) setAt(next)
      },
    })
  }, [list.length, index])
  // The ones beside the one in view stay drawn for the swipe: a video left playing there is stopped, or it plays on
  // out of sight with no controls to stop it.
  useEffect(() => {
    const track = stage.current?.firstElementChild
    if (!track) return
    Array.from(track.children).forEach((c, n) => n !== index && c.querySelectorAll('video').forEach((v) => v.pause()))
  }, [index])
  if (!f) return null
  const send = () => {
    if (!big.length) onSend(caption.trim(), list, !!asDocument)
  }
  const item = (x: File, n: number) =>
    !asDocument && isPhoto(x) ? (
      <img src={urls[n]} alt={x.name} draggable={false} className="max-h-full max-w-full select-none object-contain" />
    ) : !asDocument && isVideo(x) ? (
      // Only the one in view plays; the others are still, so one swipe never sets several going.
      Math.abs(n - index) <= 1 ? <video src={urls[n]} controls={n === index} playsInline className="max-h-full max-w-full" /> : null
    ) : (
      <div className="flex flex-col items-center gap-3 px-6 text-center">
        <FileText className="size-20 text-white/70" aria-hidden />
        <div className="break-all text-[17px]">{x.name}</div>
        <div className="text-sm text-white/60">
          {fileType({ mime: x.type, name: x.name })} · {size(x.size)}
        </div>
      </div>
    )
  return (
    // WhatsApp's way (the owner's recording, 2026-12-04): a sheet that rises over the chat, which stays dimmed above
    // it, rather than a screen of its own, so the phone's status bar keeps its own colours.
    <div role="dialog" aria-modal="true" aria-label="Send" className="fixed inset-0 z-[60] bg-black/45">
      <input
        ref={more}
        type="file"
        multiple
        hidden
        accept={asDocument ? undefined : 'image/*,video/*'}
        onChange={(e) => {
          const added = [...(e.target.files ?? [])]
          e.target.value = ''
          if (added.length) setList((l) => take(l, added).list)
        }}
      />
      <div className="absolute inset-x-0 bottom-0 top-[max(0.75rem,var(--status-clear))] flex flex-col overflow-hidden rounded-t-[14px] bg-black text-white" style={{ animation: 'chat-sheet 320ms cubic-bezier(0.32,0.72,0,1) both' }}>
        <div className="flex items-center gap-2 px-2 py-2">
          <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10 active:bg-white/10" aria-label="Cancel">
            <X className="size-[26px]" strokeWidth={1.75} />
          </button>
          <span className="min-w-0 flex-1 truncate text-center text-[15px] text-white/80">{list.length > 1 ? `${index + 1} of ${list.length}` : asDocument ? f.name : ''}</span>
          {list.length > 1 ? (
            <button type="button" onClick={() => (setList((l) => l.filter((_, k) => k !== index)), setAt((n) => Math.max(0, n - 1)))} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10 active:bg-white/10" aria-label="Remove this one">
              <Trash2 className="size-[22px]" strokeWidth={1.75} />
            </button>
          ) : (
            <span className="size-10" />
          )}
        </div>
        <div ref={stage} className="min-h-0 flex-1 touch-pan-y overflow-hidden">
          {/* A tap on a thumbnail, or a removal, glides the track there too. */}
          <div className="flex h-full transition-transform duration-[320ms] ease-[cubic-bezier(0.25,0.8,0.25,1)] will-change-transform" style={{ transform: `translate3d(${-index * 100}%, 0, 0)` }}>
            {list.map((x, n) => (
              <div key={urls[n]} className="flex h-full w-full shrink-0 items-center justify-center" aria-hidden={n !== index}>
                {item(x, n)}
              </div>
            ))}
          </div>
        </div>
        {big.length ? (
          <p role="alert" className="px-4 pt-2 text-center text-[14px] text-red-300">
            {big.length === 1 ? `"${big[0]!.name}" is ${size(big[0]!.size)}.` : `${big.length} of these are too big.`} Impulse takes files up to {MAX_MB} MB. Remove {big.length === 1 ? 'it' : 'them'} to send the rest.
          </p>
        ) : null}
        {/* The chosen ones, centred under the picture, the one in view outlined; then the add button. */}
        <div className="mx-auto flex w-fit max-w-full gap-1.5 overflow-x-auto px-3 pb-3 pt-3" aria-label="Chosen items">
          {list.length > 1 || !asDocument
            ? list.map((x, n) => (
                <button key={urls[n]} type="button" onClick={() => setAt(n)} className={cn('size-11 shrink-0 overflow-hidden rounded-[6px] transition-opacity', !asDocument && (isPhoto(x) || isVideo(x)) ? '' : 'bg-white/10', n === index ? 'outline outline-2 -outline-offset-2 outline-white' : 'opacity-60 hover:opacity-90')} aria-label={`Show ${x.name}`} aria-current={n === index}>
                  {!asDocument && isPhoto(x) ? <img src={urls[n]} alt="" className="size-full object-cover" /> : !asDocument && isVideo(x) ? <video src={`${urls[n]}#t=0.1`} muted preload="metadata" className="size-full object-cover" /> : <FileText className="m-auto size-6" aria-hidden />}
                </button>
              ))
            : null}
          {list.length < MAX_ITEMS ? (
            <button type="button" onClick={() => more.current?.click()} className="flex size-11 shrink-0 items-center justify-center rounded-[6px] bg-white/10 text-white/85 hover:bg-white/15" aria-label="Add more">
              <Plus className="size-6" strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
        {/* WhatsApp's: a round caption field and the green Send, with how many go when there are several. */}
        <div className="flex items-center gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Add a caption" aria-label="Caption" enterKeyHint="send" className="h-11 min-w-0 flex-1 rounded-full bg-white/[0.14] px-4 text-[17px] text-white outline-none placeholder:text-white/50" onKeyDown={(e) => e.key === 'Enter' && send()} />
          <button ref={hapticTap} type="button" disabled={!!big.length} onClick={send} className="relative flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)] transition-[filter] enabled:hover:brightness-[1.08] disabled:opacity-40" aria-label={`Send ${list.length > 1 ? `${list.length} items ` : ''}to ${to}`}>
            <MaterialSend className="size-6 translate-x-px" />
            {list.length > 1 ? <span className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--chat-mic)] px-1 text-[11px] font-semibold text-white ring-2 ring-black">{list.length}</span> : null}
          </button>
        </div>
      </div>
    </div>
  )
}

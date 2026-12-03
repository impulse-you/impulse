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

/** The largest file the app takes (the server's own ceiling; see src/web/chat.ts). */
export const MAX_MB = 64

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

  // A swipe sideways goes to the next or the previous item; the picture follows the finger.
  useEffect(() => {
    const el = stage.current
    if (!el || list.length < 2) return
    return gesture(el, {
      axis: 'x',
      onMove: (d) => {
        el.style.transition = 'none'
        el.style.transform = `translate3d(${d.dx}px, 0, 0)`
      },
      onEnd: (d) => {
        const go = d.dx < -50 || d.vx < -0.5 ? 1 : d.dx > 50 || d.vx > 0.5 ? -1 : 0
        el.style.transition = 'transform 220ms ease-out'
        el.style.transform = ''
        if (go) setAt((n) => Math.max(0, Math.min(list.length - 1, n + go)))
      },
    })
  }, [list.length])

  if (!f) return null
  const send = () => {
    if (!big.length) onSend(caption.trim(), list, !!asDocument)
  }
  return (
    <div role="dialog" aria-modal="true" aria-label="Send" className="fixed inset-0 z-[60] flex flex-col bg-black text-white">
      <input
        ref={more}
        type="file"
        multiple
        hidden
        accept={asDocument ? undefined : 'image/*,video/*'}
        onChange={(e) => {
          const added = [...(e.target.files ?? [])]
          e.target.value = ''
          if (added.length) setList((l) => [...l, ...added].slice(0, 10))
        }}
      />
      <div className="flex items-center gap-2 px-2 pb-2 pt-[max(0.5rem,var(--status-clear,env(safe-area-inset-top)))]">
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full bg-white/10" aria-label="Cancel">
          <X className="size-6" />
        </button>
        <span className="min-w-0 flex-1 truncate text-center text-[15px] text-white/85">{list.length > 1 ? `${index + 1} of ${list.length}` : asDocument ? f.name : ''}</span>
        {list.length > 1 ? (
          <button type="button" onClick={() => (setList((l) => l.filter((_, k) => k !== index)), setAt((n) => Math.max(0, n - 1)))} className="flex size-10 items-center justify-center rounded-full bg-white/10" aria-label="Remove this one">
            <Trash2 className="size-5" />
          </button>
        ) : (
          <span className="size-10" />
        )}
      </div>
      <div ref={stage} className="flex min-h-0 flex-1 touch-pan-y items-center justify-center overflow-hidden px-1">
        {!asDocument && isPhoto(f) ? (
          <img key={urls[index]} src={urls[index]} alt={f.name} draggable={false} className="max-h-full max-w-full select-none object-contain" />
        ) : !asDocument && isVideo(f) ? (
          <video key={urls[index]} src={urls[index]} controls playsInline className="max-h-full max-w-full" />
        ) : (
          <div className="flex flex-col items-center gap-3 px-6 text-center">
            <FileText className="size-20 text-white/70" aria-hidden />
            <div className="break-all text-[17px]">{f.name}</div>
            <div className="text-sm text-white/60">
              {fileType({ mime: f.type, name: f.name })} · {size(f.size)}
            </div>
          </div>
        )}
      </div>
      {big.length ? (
        <p role="alert" className="px-4 pb-2 text-center text-[14px] text-red-300">
          {big.length === 1 ? `"${big[0]!.name}" is ${size(big[0]!.size)}.` : `${big.length} of these are too big.`} Impulse takes files up to {MAX_MB} MB. Remove {big.length === 1 ? 'it' : 'them'} to send the rest.
        </p>
      ) : null}
      <div className="flex gap-2 overflow-x-auto px-3 pb-2" aria-label="Chosen items">
        {list.length > 1 || !asDocument
          ? list.map((x, n) => (
              <button key={n} type="button" onClick={() => setAt(n)} className={cn('size-12 shrink-0 overflow-hidden rounded-md bg-white/10', n === index ? 'ring-2 ring-white' : 'opacity-70')} aria-label={`Show ${x.name}`} aria-current={n === index}>
                {!asDocument && isPhoto(x) ? <img src={urls[n]} alt="" className="size-full object-cover" /> : !asDocument && isVideo(x) ? <video src={`${urls[n]}#t=0.1`} muted preload="metadata" className="size-full object-cover" /> : <FileText className="m-auto size-6" aria-hidden />}
              </button>
            ))
          : null}
        {list.length < 10 ? (
          <button type="button" onClick={() => more.current?.click()} className="flex size-12 shrink-0 items-center justify-center rounded-md border border-white/30 text-white/80" aria-label="Add more">
            <Plus className="size-6" />
          </button>
        ) : null}
      </div>
      <div className="flex items-end gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1">
        <div className="flex min-h-12 min-w-0 flex-1 flex-col justify-center rounded-[1.5rem] bg-white/12 px-4 ring-1 ring-white/15">
          <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Add a caption…" aria-label="Caption" enterKeyHint="send" className="h-12 w-full bg-transparent text-[16px] text-white outline-none placeholder:text-white/50" onKeyDown={(e) => e.key === 'Enter' && send()} />
        </div>
        <button ref={hapticTap} type="button" disabled={!!big.length} onClick={send} className="flex size-12 shrink-0 items-center justify-center rounded-full bg-white text-neutral-950 disabled:opacity-40" aria-label={`Send to ${to}`}>
          <MaterialSend className="size-6 translate-x-px" />
        </button>
      </div>
      <div className="pb-1 text-center text-[12px] text-white/45">{to}</div>
    </div>
  )
}

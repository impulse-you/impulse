// Pictures and videos full screen, as WhatsApp opens them: swipe sideways for the next one in the
// conversation, swipe down (or Escape) to close, pinch or double-tap to zoom, and Share or Save through the
// phone's own sheet.
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Share2 } from 'lucide-react'
import { isVideo, timeLabel, dayLabel, type ChatFile } from '@/lib/chat'
import { claimSound } from '@/components/chat/voice'

export interface Shown { file: ChatFile; at: string; from: string }

export function Viewer({ all, start, onClose, names }: { all: Shown[]; start: number; onClose: () => void; names: (from: string) => string }) {
  const [i, setI] = useState(start)
  const [zoom, setZoom] = useState(1)
  const [drag, setDrag] = useState({ x: 0, y: 0 })
  const touch = useRef<{ x: number; y: number; d?: number; z: number } | undefined>(undefined)
  const s = all[i]
  const go = (n: number) => {
    if (n < 0 || n >= all.length) return
    setI(n)
    setZoom(1)
  }
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft') go(i - 1)
      if (e.key === 'ArrowRight') go(i + 1)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  if (!s) return null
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
  return (
    <div role="dialog" aria-modal="true" aria-label="Photo viewer" className="fixed inset-0 z-[60] flex flex-col bg-black text-white" style={{ opacity: 1 - Math.min(0.6, Math.abs(drag.y) / 400) }}>
      <div className="flex items-center gap-3 px-2 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10" aria-label="Close">
          <ArrowLeft className="size-6" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-medium">{names(s.from)}</div>
          <div className="text-xs text-white/70">
            {dayLabel(s.at)}, {timeLabel(s.at)}
          </div>
        </div>
        <button type="button" onClick={() => void share()} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10" aria-label="Share or save">
          {typeof navigator.share === 'function' ? <Share2 className="size-5" /> : <Download className="size-5" />}
        </button>
      </div>
      <div
        className="relative flex flex-1 touch-none items-center justify-center overflow-hidden"
        onTouchStart={(e) => {
          const [a, b] = [e.touches[0]!, e.touches[1]]
          touch.current = { x: a.clientX, y: a.clientY, z: zoom, ...(b ? { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) } : {}) }
        }}
        onTouchMove={(e) => {
          const t = touch.current
          if (!t) return
          const [a, b] = [e.touches[0]!, e.touches[1]]
          if (b && t.d) setZoom(Math.max(1, Math.min(4, (t.z * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) / t.d)))
          else if (zoom === 1) setDrag({ x: a.clientX - t.x, y: a.clientY - t.y })
        }}
        onTouchEnd={() => {
          if (Math.abs(drag.y) > 120 && Math.abs(drag.y) > Math.abs(drag.x)) onClose()
          else if (drag.x < -70) go(i + 1)
          else if (drag.x > 70) go(i - 1)
          setDrag({ x: 0, y: 0 })
          touch.current = undefined
        }}
        onDoubleClick={() => setZoom((z) => (z > 1 ? 1 : 2.5))}
      >
        {isVideo(s.file) ? (
          <video key={s.file.url} src={s.file.url} controls autoPlay playsInline className="max-h-full max-w-full" onPlay={(e) => claimSound(e.currentTarget as unknown as HTMLAudioElement)} />
        ) : (
          <img key={s.file.url} src={s.file.url} alt={s.file.name ?? 'Photo'} className="max-h-full max-w-full select-none object-contain transition-transform" style={{ transform: `translate(${drag.x}px, ${drag.y}px) scale(${zoom})` }} draggable={false} />
        )}
        {i > 0 ? (
          <button type="button" onClick={() => go(i - 1)} className="absolute left-2 hidden size-11 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 sm:flex" aria-label="Previous">
            <ChevronLeft className="size-6" />
          </button>
        ) : null}
        {i < all.length - 1 ? (
          <button type="button" onClick={() => go(i + 1)} className="absolute right-2 hidden size-11 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 sm:flex" aria-label="Next">
            <ChevronRight className="size-6" />
          </button>
        ) : null}
      </div>
      {all.length > 1 ? (
        <div className="flex justify-center gap-1 overflow-x-auto px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
          {all.map((x, n) => (
            <button key={x.file.url} type="button" onClick={() => go(n)} className={`size-12 shrink-0 overflow-hidden rounded ${n === i ? 'ring-2 ring-white' : 'opacity-60'}`} aria-label={`Show item ${n + 1}`}>
              {isVideo(x.file) ? <video src={`${x.file.url}#t=0.1`} preload="metadata" muted className="size-full object-cover" /> : <img src={x.file.url} alt="" loading="lazy" className="size-full object-cover" />}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

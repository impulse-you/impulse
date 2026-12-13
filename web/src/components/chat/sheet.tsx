// A panel that rises from the bottom of the screen over a dimmed chat, as WhatsApp's attach menu and its
// "open with" list do. It closes on a tap outside, on a drag downwards, on Escape and on the phone's Back.
import { useEffect, useRef, type ReactNode } from 'react'
import { gesture } from '@/lib/gesture'
import { useBackClose } from '@/lib/back'
import { cn } from '@/lib/utils'
import { X } from 'lucide-react'

export function Sheet({ title, label, onClose, children, className, closeButton = !!title }: { title?: string; /** Its name for a screen reader, when it draws its own heading. */ label?: string; onClose: () => void; children: ReactNode; className?: string; /** The computer's close button in the corner: shown with a title, or asked for by a sheet with its own heading. */ closeButton?: boolean }) {
  const panel = useRef<HTMLDivElement>(null)
  useBackClose(true, onClose)
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  // Pulled down by its handle or its own top, it follows the finger and goes away past a third of its height.
  useEffect(() => {
    const el = panel.current
    if (!el) return
    return gesture(el, {
      axis: 'y',
      edge: 0,
      onStart: (_a, e) => !(e.target as HTMLElement).closest('[data-scroll]') || (e.target as HTMLElement).closest('[data-scroll]')!.scrollTop <= 0,
      onMove: (d) => {
        el.style.transition = 'none'
        el.style.transform = `translate3d(0, ${Math.max(0, d.dy)}px, 0)`
      },
      onEnd: (d) => {
        if (d.dy > el.offsetHeight / 3 || d.vy > 0.6) return onClose()
        el.style.transition = 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)'
        el.style.transform = ''
      },
    })
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={label ?? title ?? 'Options'}>
      <div className="absolute inset-0 bg-black/35" style={{ animation: 'chat-fade 200ms ease-out both' }} onClick={onClose} />
      <div ref={panel} className={cn('chat-sheet relative w-full max-w-md rounded-t-surface bg-[var(--chat-surface)] pb-[max(0.75rem,env(safe-area-inset-bottom))] elevation-overlay sm:rounded-surface', className)} style={{ animation: 'chat-sheet 300ms cubic-bezier(0.22, 1, 0.36, 1) both' }}>
        <div className="flex justify-center pb-1 pt-2 sm:hidden" aria-hidden>
          <span className="h-1 w-9 rounded-full bg-black/15" />
        </div>
        {title ? <h2 className="truncate px-5 pb-2 pt-1 text-center text-body/[inherit] font-semibold text-[var(--chat-ink)] sm:px-12 sm:pt-2.5">{title}</h2> : null}
        {/* On a computer, where there is no swipe down: a close button in the top right corner, 8 in with corners of
            12, so it shares the dialog's curve, and lit under the mouse. */}
        {closeButton ? (
          <button type="button" onClick={onClose} className="absolute right-2 top-2 hidden size-10 items-center justify-center rounded-card text-[var(--chat-ink-soft)] active:bg-[var(--chat-press)] sm:flex" aria-label="Close">
            <X className="size-5" />
          </button>
        ) : null}
        {children}
      </div>
    </div>
  )
}

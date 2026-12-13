import * as React from 'react'
import * as D from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './button'

export const Dialog = D.Root
export const DialogTrigger = D.Trigger
export const DialogClose = D.Close

/**
 * A popup. It is named by its title, traps the keyboard while open, closes on Escape, and gives focus back to
 * what opened it (all from Radix). It never grows past the screen: a long form scrolls inside it, also when
 * the on-screen keyboard takes half the height.
 * It scrolls up and down only, never sideways, whatever is put in it.
 */
export function DialogContent({ className, title, description, children, top, focusFirst = true }: { className?: string; title: string; description?: string; children: React.ReactNode; top?: boolean; focusFirst?: boolean }) {
  const [typing, setTyping] = React.useState(false)
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-40 bg-ink/40 animate-[fade-in_150ms_ease-out]" />
      <D.Content
        // `top`: a form opens in the middle, and on a phone moves to the top while its field is being typed in,
        // where the keyboard cannot rise over it (the owner wanted it centred, 2026-12-03).
        // `focusFirst` off: the keyboard waits for a tap instead of covering the dialog the moment it opens.
        onOpenAutoFocus={focusFirst ? undefined : (e) => e.preventDefault()}
        data-typing={typing || undefined}
        onFocus={top ? (e) => setTyping(/^(INPUT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) : undefined}
        onBlur={top ? () => setTyping(false) : undefined}
        className={cn(
          'fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto overflow-x-hidden overscroll-contain rounded-card border border-line bg-paper p-6 elevation-overlay animate-[pop-in_200ms_ease-out]',
          top && 'transition-[top,translate] duration-200 max-sm:data-[typing]:top-[max(1rem,env(safe-area-inset-top))] max-sm:data-[typing]:translate-y-0',
          className,
        )}
      >
        <D.Title className="pr-10 font-serif text-heading">{title}</D.Title>
        {description ? <D.Description className="mt-1 text-small leading-relaxed text-ink-soft">{description}</D.Description> : <D.Description className="sr-only">{title}</D.Description>}
        <div className="mt-5">{children}</div>
        <D.Close className="absolute right-3 top-3 flex size-10 items-center justify-center rounded-full text-ink-soft hover:bg-mist" aria-label="Close">
          <X className="size-4" aria-hidden />
        </D.Close>
      </D.Content>
    </D.Portal>
  )
}

/**
 * Asks before something that cannot be undone. The safe answer has focus first, so a stray Enter cancels.
 */
export function Confirm({
  open,
  onOpenChange,
  title,
  description,
  action,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  action: string
  onConfirm: () => Promise<void> | void
}) {
  const [busy, setBusy] = React.useState(false)
  return (
    <D.Root open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent title={title} description={description}>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <D.Close asChild>
            <Button variant="outline" autoFocus disabled={busy}>
              Cancel
            </Button>
          </D.Close>
          <Button
            variant="danger"
            aria-busy={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await onConfirm()
                onOpenChange(false)
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? 'Working…' : action}
          </Button>
        </div>
      </DialogContent>
    </D.Root>
  )
}

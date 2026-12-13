// Short messages that something happened ("Saved", "Link copied") or failed. They appear at the bottom, are
// read out by screen readers without taking focus, and leave by themselves.
import { useSyncExternalStore } from 'react'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'

interface Toast {
  id: number
  text: string
  bad: boolean
}
let toasts: Toast[] = []
let nextId = 1
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/** Says something briefly. Errors stay a little longer. */
export function toast(text: string, kind: 'ok' | 'bad' = 'ok') {
  const t = { id: nextId++, text, bad: kind === 'bad' }
  toasts = [...toasts.slice(-2), t]
  emit()
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id)
    emit()
  }, t.bad ? 6000 : 3000)
}

/** What to tell a person when something they asked for failed. */
export const reason = (err: unknown) => (err instanceof ApiError ? err.message : "That didn't go through. Check your connection and try again.")

/**
 * Runs something a person asked for and tells them if it failed, so a tap never does nothing in silence.
 * Returns whether it worked.
 */
export async function attempt(action: () => Promise<unknown>, done?: string): Promise<boolean> {
  try {
    await action()
    if (done) toast(done)
    return true
  } catch (err) {
    toast(reason(err), 'bad')
    return false
  }
}

export function Toaster() {
  const list = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => toasts,
  )
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 sm:bottom-6">
      {/* Two regions that are always present, so a screen reader is listening before anything is said. */}
      <div role="status" aria-live="polite" className="flex flex-col items-center gap-2">
        {list.filter((t) => !t.bad).map((t) => <Bubble key={t.id} t={t} />)}
      </div>
      <div role="alert" aria-live="assertive" className="flex flex-col items-center gap-2">
        {list.filter((t) => t.bad).map((t) => <Bubble key={t.id} t={t} />)}
      </div>
    </div>
  )
}

function Bubble({ t }: { t: Toast }) {
  return <div className={cn('pointer-events-auto max-w-sm rounded-full px-4 py-2.5 text-small font-medium elevation-floating animate-[rise-in_150ms_ease-out]', t.bad ? 'bg-danger text-white' : 'bg-ink text-paper')}>{t.text}</div>
}

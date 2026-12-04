// "Forward to…", as WhatsApp asks: the person's chats with a tick beside each chosen one, and Send. The
// message arrives in each as their own, marked Forwarded.
import { GroupFace, ImpulseAvatar, MaterialSend } from '@/components/chat/wa-icons'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { api } from '@/lib/api'
import { Sheet } from '@/components/chat/sheet'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/utils'

interface Row { id: string; name: string; isGroup: boolean; picture?: string }

export function ForwardPicker({ ids, onClose, onSent }: { ids: string[]; onClose: () => void; onSent?: () => void }) {
  const q = useQuery({ queryKey: ['chats'], queryFn: () => api<{ chats: Row[] }>('/chats') })
  const [to, setTo] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  // Each message and chat it has already reached, so a retry after a failure part way (with the same chats or others
  // ticked) sends each message only where it has not gone, never a second copy.
  const done = useRef(new Set<string>())
  const rows = q.data?.chats ?? []
  const send = async () => {
    if (!to.length || busy) return
    setBusy(true)
    try {
      // Several messages go one after another, in the order they were written.
      // One chat a time, so what went is known exactly even when the server stops part way through several.
      for (const id of ids) {
        for (const c of to) {
          if (done.current.has(`${id}>${c}`)) continue
          await api('/chat/forward', { id, to: [c] })
          done.current.add(`${id}>${c}`)
        }
      }
      toast(ids.length > 1 ? `${ids.length} messages forwarded` : to.length === 1 ? 'Forwarded' : `Forwarded to ${to.length} chats`)
      onSent?.()
      onClose()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'That did not go. Try again.', 'bad')
      setBusy(false)
    }
  }
  return (
    <Sheet title="Forward to" onClose={onClose}>
      {rows.length ? (
        <ul className="max-h-[55vh] overflow-y-auto">
          {rows.map((c) => {
            const on = to.includes(c.id)
            return (
              <li key={c.id}>
                <button type="button" role="checkbox" aria-checked={on} onClick={() => setTo((t) => (on ? t.filter((x) => x !== c.id) : [...t, c.id]))} className="flex w-full items-center gap-3.5 px-5 py-2.5 text-left active:bg-[var(--chat-press)]">
                  <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-ink text-lg font-medium text-paper">
                    {c.isGroup ? <GroupFace picture={c.picture} size="md" /> : <ImpulseAvatar className="size-full" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[16px]">{c.name}</span>
                  <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-[var(--chat-ink)] bg-[var(--chat-ink)] text-[var(--chat-bg)]' : 'border-[var(--color-field)]')}>{on ? <Check className="size-4" strokeWidth={3} aria-hidden /> : null}</span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="px-6 py-8 text-center text-[15px] text-[var(--chat-meta)]">{q.isLoading ? 'Loading…' : 'No chats yet.'}</p>
      )}
      {rows.length ? (
        <div className="flex items-center gap-3 px-5 pb-1 pt-3">
          <span className="min-w-0 flex-1 truncate text-[14px] text-[var(--chat-meta)]">{to.length ? rows.filter((r) => to.includes(r.id)).map((r) => r.name).join(', ') : 'Choose where it goes'}</span>
          <button type="button" disabled={!to.length || busy} onClick={() => void send()} className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)] transition-[filter] enabled:hover:brightness-[1.08] disabled:opacity-40" aria-label="Forward">
            <MaterialSend className="size-6 translate-x-px" />
          </button>
        </div>
      ) : null}
    </Sheet>
  )
}

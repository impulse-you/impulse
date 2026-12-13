// "Forward to…", as WhatsApp asks: the person's chats with a tick beside each chosen one, and Send. The
// message arrives in each as their own, marked Forwarded. Above them, the way out to another app (WhatsApp, Messages,
// Telegram): the device's share sheet, or where it has none, the text to WhatsApp, Telegram or mail.
import { GroupFace, ImpulseAvatar, MaterialSend } from '@/components/chat/wa-icons'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Share2 } from 'lucide-react'
import type { ChatItem } from '@/lib/chat'
import { canShareOut, shareLinks, useShareOut } from '@/lib/share-out'
import { api } from '@/lib/api'
import { Sheet } from '@/components/chat/sheet'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/utils'

interface Row { id: string; name: string; isGroup: boolean; picture?: string }

export function ForwardPicker({ ids, items, onClose, onSent }: { ids: string[]; /** The same messages, for another app. */ items: ChatItem[]; onClose: () => void; onSent?: () => void }) {
  const out = useShareOut(items)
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
      {out.empty ? null : canShareOut() ? (
        <button type="button" disabled={!out.ready && !out.later} onClick={() => (out.later ? out.prepare() : void out.share().then((ok) => ok && onClose()))} className="flex w-full items-center gap-3.5 px-5 py-2.5 text-left active:bg-[var(--chat-press)] disabled:opacity-60">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--chat-press)] text-[var(--chat-ink)]">
            <Share2 className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 truncate text-body/[inherit]">{out.later ? 'Share to another app' : !out.ready ? 'Getting it ready…' : out.tapped ? 'Ready. Tap to share' : 'Share to another app'}</span>
        </button>
      ) : out.text ? (
        <div className="flex items-center gap-3.5 px-5 py-2.5">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--chat-press)] text-[var(--chat-ink)]" aria-hidden>
            <Share2 className="size-5" />
          </span>
          <span className="min-w-0 flex-1 truncate text-body/[inherit]">Send to</span>
          <span className="flex shrink-0 gap-2">
            {shareLinks(out.text).map((l) => (
              <a key={l.name} href={l.href} target="_blank" rel="noopener noreferrer" onClick={onClose} className="rounded-full bg-[var(--chat-chip)] px-3 py-1.5 text-small/[inherit] font-medium text-[var(--chat-ink)] transition-colors hover:bg-[color-mix(in_srgb,var(--chat-ink)_8%,var(--chat-chip))]">
                {l.name}
              </a>
            ))}
          </span>
        </div>
      ) : null}
      {rows.length ? (
        <ul className="max-h-[55vh] overflow-y-auto">
          {rows.map((c) => {
            const on = to.includes(c.id)
            return (
              <li key={c.id}>
                <button type="button" role="checkbox" aria-checked={on} onClick={() => setTo((t) => (on ? t.filter((x) => x !== c.id) : [...t, c.id]))} className="flex w-full items-center gap-3.5 px-5 py-2.5 text-left active:bg-[var(--chat-press)]">
                  <span className={cn('flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full text-body font-medium text-paper', c.isGroup ? 'bg-ink' : '')}>
                    {c.isGroup ? <GroupFace picture={c.picture} size="md" /> : <ImpulseAvatar className="size-full" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-body/[inherit]">{c.name}</span>
                  <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-[var(--chat-ink)] bg-[var(--chat-ink)] text-[var(--chat-bg)]' : 'border-[var(--color-field)]')}>{on ? <Check className="size-4" strokeWidth={3} aria-hidden /> : null}</span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="px-6 py-8 text-center text-body/[inherit] text-[var(--chat-meta)]">{q.isLoading ? 'Loading…' : 'No chats yet.'}</p>
      )}
      {rows.length ? (
        <div className="flex items-center gap-3 px-5 pb-1 pt-3">
          <span className="min-w-0 flex-1 truncate text-small/[inherit] text-[var(--chat-meta)]">{to.length ? rows.filter((r) => to.includes(r.id)).map((r) => r.name).join(', ') : 'Choose where it goes'}</span>
          <button type="button" disabled={!to.length || busy} onClick={() => void send()} className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)] transition-[filter] enabled:hover:brightness-[1.08] disabled:opacity-40" aria-label="Forward">
            <MaterialSend className="size-6 translate-x-px" />
          </button>
        </div>
      ) : null}
    </Sheet>
  )
}

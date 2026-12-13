// Who reacted to a message, as WhatsApp shows it when its reaction pill is tapped (the owner's screenshot,
// 2026-12-04): a sheet with "N Reactions", a button to add one, a chip per emoji with its count (and All when there
// are several kinds), and the people with their pictures and their emoji. Yours says "Tap to remove".
import { useState, type ReactNode } from 'react'
import { SmilePlus } from 'lucide-react'
import { Sheet } from '@/components/chat/sheet'
import type { ChatItem } from '@/lib/chat'
import { cn } from '@/lib/utils'

export function ReactionsSheet(p: { item: ChatItem; names: (from: string) => string; face: (from: string) => ReactNode; onAdd: () => void; onRemove: () => void; onClose: () => void }) {
  const all = p.item.reactions ?? []
  const kinds = [...all.reduce((m, r) => m.set(r.emoji, (m.get(r.emoji) ?? 0) + 1), new Map<string, number>())]
  const [only, setOnly] = useState<string>()
  // Yours first, as WhatsApp lists them.
  const shown = all.filter((r) => !only || r.emoji === only).sort((a, b) => Number(b.from === 'me') - Number(a.from === 'me'))
  const chip = 'flex h-10 min-w-[5.5rem] items-center justify-center gap-1.5 rounded-full px-4 text-[17px] ring-1'
  return (
    <Sheet label={`${all.length} ${all.length === 1 ? 'Reaction' : 'Reactions'}`} onClose={p.onClose} className="min-h-[45dvh]" closeButton>
      <h2 className="px-5 pb-2 pt-1 text-heading/[inherit] font-semibold">{all.length} {all.length === 1 ? 'Reaction' : 'Reactions'}</h2>
      {/* Room above and below the chips: a row that scrolls clips what lies outside it, and their outline does. */}
      <div className="flex gap-2.5 overflow-x-auto px-5 pb-3 pt-1.5" role="toolbar" aria-label="Reactions">
        <button type="button" onClick={p.onAdd} className={cn(chip, 'ring-[var(--chat-line)] text-[var(--chat-ink-soft)]')} aria-label="Add a reaction">
          <SmilePlus className="size-6" strokeWidth={1.75} />
        </button>
        {kinds.length > 1 ? (
          <button type="button" onClick={() => setOnly(undefined)} aria-pressed={!only} className={cn(chip, !only ? 'bg-[var(--chat-press)] ring-transparent' : 'ring-[var(--chat-line)]')}>
            <span className="text-body/[inherit] font-medium">All</span> <span className="text-body/[inherit] tabular-nums text-[var(--chat-meta)]">{all.length}</span>
          </button>
        ) : null}
        {kinds.map(([emoji, n]) => (
          <button key={emoji} type="button" onClick={() => setOnly(kinds.length > 1 && only !== emoji ? emoji : undefined)} aria-pressed={kinds.length > 1 ? only === emoji : undefined} className={cn(chip, kinds.length > 1 && only === emoji ? 'bg-[var(--chat-press)] ring-transparent' : 'ring-[var(--chat-line)]')} aria-label={`${emoji} ${n}`}>
            <span>{emoji}</span> <span className="text-body/[inherit] tabular-nums text-[var(--chat-meta)]">{n}</span>
          </button>
        ))}
      </div>
      <ul className="pb-2">
        {shown.map((r, i) => {
          const me = r.from === 'me'
          const row = (
            <>
              <span className="block size-11 shrink-0 overflow-hidden rounded-full" aria-hidden>{p.face(r.from)}</span>
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[17px]">{me ? 'You' : p.names(r.from)}</span>
                {me ? <span className="block text-small/[inherit] text-[var(--chat-meta)]">Tap to remove</span> : null}
              </span>
              <span className="text-heading/[inherit]" aria-hidden>{r.emoji}</span>
            </>
          )
          return (
            <li key={`${r.from}-${i}`}>
              {me ? (
                <button type="button" onClick={p.onRemove} className="flex w-full items-center gap-4 px-5 py-2.5 active:bg-[var(--chat-press)]" aria-label={`You reacted ${r.emoji}. Tap to remove`}>
                  {row}
                </button>
              ) : (
                <div className="flex items-center gap-4 px-5 py-2.5" aria-label={`${p.names(r.from)} reacted ${r.emoji}`}>{row}</div>
              )}
            </li>
          )
        })}
      </ul>
    </Sheet>
  )
}

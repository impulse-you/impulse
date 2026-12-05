// Starred messages, as WhatsApp lists them: each with who wrote it, in which chat and when; a tap goes to it.
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Star } from 'lucide-react'
import { api } from '@/lib/api'
import { dayLabel, timeLabel, type ChatItem } from '@/lib/chat'
import { Panel } from '@/components/chat/sheets'
import { FIND_EVENT, FIND_KEY } from '@/lib/keys'

type StarredItem = ChatItem & { thread: string; chat: string }

export function StarredPanel({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const q = useQuery({ queryKey: ['starred'], queryFn: () => api<{ items: StarredItem[] }>('/chat/starred') })
  const open = (i: StarredItem) => {
    try {
      sessionStorage.setItem(FIND_KEY, JSON.stringify({ thread: i.thread, id: i.id, q: '' }))
    } catch {
      /* opens the chat at its end */
    }
    // The chat already open on it goes to it itself (routes/chat.tsx); another one opens and finds it.
    window.dispatchEvent(new CustomEvent(FIND_EVENT, { detail: { thread: i.thread, id: i.id } }))
    onClose()
    void navigate(i.thread === 'impulse' ? { to: '/chat' } : { to: '/chat/$id', params: { id: i.thread } })
  }
  const words = (i: StarredItem) => i.text || (i.kind === 'voice' ? 'Voice message' : i.kind === 'location' ? (i.location?.label ?? 'Location') : i.files?.length ? (/^image\//.test(i.files[0]!.mime) ? 'Photo' : /^video\//.test(i.files[0]!.mime) ? 'Video' : (i.files[0]!.name ?? 'Document')) : '')
  return (
    <Panel title="Starred messages" onClose={onClose}>
      {q.data?.items.length ? (
        <ul className="divide-y divide-[var(--chat-line)] bg-[var(--chat-surface)]">
          {q.data.items.map((i) => (
            <li key={i.id}>
              <button type="button" onClick={() => open(i)} className="block w-full px-4 py-3 text-left active:bg-[var(--chat-press)]">
                <span className="flex items-baseline justify-between gap-2 text-[13px] text-[var(--chat-meta)]">
                  <span className="truncate">
                    {i.from === 'me' ? 'You' : i.from === 'impulse' ? 'Impulse' : 'Member'} · {i.chat}
                  </span>
                  <span className="shrink-0">
                    {dayLabel(i.at)}, {timeLabel(i.at)}
                  </span>
                </span>
                <span className="mt-1 flex items-start gap-2">
                  <span className="line-clamp-3 flex-1 whitespace-pre-wrap text-[15.5px] leading-snug text-[var(--chat-ink)]">{words(i)}</span>
                  <Star className="mt-0.5 size-3.5 shrink-0 fill-[var(--chat-meta)] text-[var(--chat-meta)]" aria-hidden />
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex flex-col items-center px-8 py-16 text-center">
          <span className="flex size-20 items-center justify-center rounded-full bg-[var(--chat-surface)] text-[var(--chat-ink)]">
            <Star className="size-9" aria-hidden />
          </span>
          <p className="mt-4 text-[15px] text-[var(--chat-meta)]">{q.isLoading ? 'Loading…' : 'Press and hold a message and tap Star, and it is kept here so you can find it again.'}</p>
        </div>
      )}
    </Panel>
  )
}

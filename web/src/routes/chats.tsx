// The list of chats, as WhatsApp's Chats tab: Impulse first, then group chats, each with its last message and
// time, and a button for a new group. On a phone it is its own screen; on a computer it is the left pane
// beside the open conversation, as WhatsApp Web lays them out.
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageSquarePlus, Users } from 'lucide-react'
import { api } from '@/lib/api'
import { timeLabel, dayLabel, dayKey } from '@/lib/chat'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { attempt } from '@/components/ui/toast'
import { Conversation } from '@/routes/chat'
import { cn } from '@/lib/utils'
import { canChat } from '@/lib/install'
import { look } from '@/lib/look'

export interface ChatRow { id: string; name: string; isGroup: boolean; last?: { text: string; at: string; from: string }; unread?: number }

const when = (at: string) => (dayKey(at) === dayKey(new Date()) ? timeLabel(at) : dayLabel(at))

export function ChatList({ active }: { active?: string }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['chats'], queryFn: () => api<{ chats: ChatRow[] }>('/chats'), refetchInterval: 5000 })
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const chats = list.data?.chats ?? [{ id: 'impulse', name: 'Impulse', isGroup: false }]
  return (
    <div className="wa flex h-full flex-col bg-white">
      <div className="flex items-center justify-between px-4 pb-2 pt-[max(0.75rem,var(--status-clear))]">
        <h1 className={cn('font-semibold', look() === 'ios' ? 'text-[32px] font-bold tracking-tight text-[#111b21]' : 'text-[22px] text-[var(--wa-green-dark)] sm:text-[#111b21]')}>Chats</h1>
        <button type="button" onClick={() => setCreating(true)} className="flex size-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5" aria-label="New group">
          <MessageSquarePlus className="size-[22px]" />
        </button>
      </div>
      <ul className="flex-1 overflow-y-auto" aria-label="Chats">
        {chats.map((c) => (
          <li key={c.id}>
            <Link to={c.id === 'impulse' ? '/chat' : '/chat/$id'} params={c.id === 'impulse' ? undefined : { id: c.id }} className={cn('flex items-center gap-3 px-3 py-2.5 hover:bg-[#f5f6f6]', active === c.id ? 'bg-[#f0f2f5]' : '')}>
              <span className="size-12 shrink-0 overflow-hidden rounded-full bg-ink">
                {c.isGroup ? (
                  <span className="flex size-full items-center justify-center bg-[#dfe5e7] text-[#8696a0]">
                    <Users className="size-6" aria-hidden />
                  </span>
                ) : (
                  <img src="/brand/impulse-icon-dark.svg" alt="" className="size-full" />
                )}
              </span>
              <span className="min-w-0 flex-1 border-b border-[#e9edef] pb-2.5 pt-0.5">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[16.5px] text-[#111b21]">{c.name}</span>
                  {c.last ? <span className={cn('shrink-0 text-xs', c.unread ? 'font-medium text-[var(--wa-green)]' : 'text-[#667781]')}>{when(c.last.at)}</span> : null}
                </span>
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-[14px] text-[#667781]">{c.last ? `${c.last.from === 'me' ? 'You: ' : ''}${c.last.text}` : c.isGroup ? 'Group chat' : 'Your assistant'}</span>
                  {c.unread ? <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--wa-green)] px-1.5 text-[11px] font-semibold text-white">{c.unread}</span> : null}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <Dialog open={creating} onOpenChange={(o) => (setCreating(o), setName(''))}>
        <DialogContent title="New group" description="A group chat with friends and Impulse. Impulse reads along and helps with plans, bookings and splitting costs. Anyone you invite needs Impulse on their phone.">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void attempt(async () => {
                const g = await api<{ id: string }>('/chat/groups', { name: name.trim() })
                await qc.invalidateQueries({ queryKey: ['chats'] })
                setCreating(false)
                void navigate({ to: '/chat/$id', params: { id: g.id } })
              })
            }}
            className="space-y-4"
          >
            <Field label="Group name">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus />
            </Field>
            <Button type="submit" size="lg" className="w-full" disabled={!name.trim()}>
              Create group
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** Chat on a computer: the list on the left, the conversation on the right. On a phone, just the conversation. */
export function ChatFrame({ active, children }: { active: string; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0">
      <aside className="hidden w-[22rem] shrink-0 border-r border-[#e9edef] sm:block lg:w-[26rem]">
        <ChatList active={active} />
      </aside>
      <div className="relative min-w-0 flex-1">{children}</div>
    </div>
  )
}

export function ChatsPage() {
  return <ChatList />
}

export function GroupChatPage() {
  const { id } = useParams({ strict: false }) as { id: string }
  return (
    <ChatFrame active={id}>
      <Conversation key={id} thread={id} />
    </ChatFrame>
  )
}

export function ImpulseChatPage() {
  return (
    <ChatFrame active="impulse">
      <Conversation thread="impulse" />
    </ChatFrame>
  )
}

/** Opening a group's invite link: join, then into the group. */
export function JoinGroupPage() {
  const { code } = useParams({ strict: false }) as { code: string }
  const navigate = useNavigate()
  const join = useQuery({ queryKey: ['join', code], queryFn: () => api<{ id: string; name: string }>('/chat/join', { code }), retry: false, staleTime: Infinity })
  const here = canChat()
  useEffect(() => {
    if (join.data && here) void navigate({ to: '/chat/$id', params: { id: join.data.id }, replace: true })
  }, [join.data, here, navigate])
  return (
    <div className="mx-auto max-w-sm px-5 py-16 text-center">
      {join.data && !here ? (
        <>
          <h1 className="font-serif text-2xl">You're in "{join.data.name}"</h1>
          <p className="mt-2 text-ink-soft">The group chat is in the Impulse app. Open Impulse from your Home Screen to see it.</p>
          <p className="mt-4 text-sm text-ink-soft">
            No Impulse on your Home Screen yet? <Link to="/settings" className="underline">Add it from Settings</Link>.
          </p>
        </>
      ) : join.isError ? (
        <>
          <h1 className="font-serif text-2xl">This invite has expired</h1>
          <p className="mt-2 text-ink-soft">Ask for a new link to the group.</p>
        </>
      ) : (
        <p role="status" className="text-ink-soft">Joining the group…</p>
      )}
    </div>
  )
}

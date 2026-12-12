// The down arrow beside the chat's call button (issue #359): whose Impulse to call. Impulse is first, then the
// Impulse of the first few people trusted both ways, and a row for the rest that opens Connections, where each
// person has a call button of their own. With nobody trusted there is nothing to choose, so there is no arrow.
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown } from 'lucide-react'
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import type { Callee } from '@/components/call-sheet'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { CALL_ALL, CALL_LIST, callName, callable } from '../../../../shared/trusted.ts'

interface Trusted { link: string; connectionsOn: boolean; contacts: Array<{ userId: string; name: string; status: string }> }

export function CallWho({ onPick, glass }: { onPick: (to?: Callee) => void; glass?: boolean }) {
  const navigate = useNavigate()
  // The same list the Connections page shows, kept for a few minutes: the server decides again when the call is made.
  const q = useQuery({ queryKey: ['connections'], queryFn: () => api<Trusted>('/connections'), staleTime: 5 * 60_000 })
  const people = callable(q.data)
  if (!people.length) return null
  return (
    <MenuRoot>
      <MenuTrigger aria-label="Choose whose Impulse to call" className={cn('flex shrink-0 items-center justify-center rounded-full', glass ? 'chat-glass -ml-1 h-[44.33px] w-8' : '-ml-2 h-11 w-7 hover:bg-[var(--chat-press)]')}>
        <ChevronDown className="size-4" strokeWidth={2} />
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={() => onPick()}>{callName()}</MenuItem>
        {people.slice(0, CALL_LIST).map((p) => (
          <MenuItem key={p.userId} onSelect={() => onPick({ userId: p.userId, name: p.name })}>{callName(p)}</MenuItem>
        ))}
        {/* More than a few: the list stays short, and Connections has a call button beside every one of them. */}
        {people.length > CALL_LIST ? <MenuItem onSelect={() => void navigate({ to: '/connections' })} className="text-ink-soft">{CALL_ALL}</MenuItem> : null}
      </MenuContent>
    </MenuRoot>
  )
}

// The down arrow beside the chat's call button (issue #359): whose Impulse to call. Impulse is first, then the
// Impulse of each person trusted both ways. With nobody trusted there is nothing to choose, so there is no arrow.
import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import type { Callee } from '@/components/call-sheet'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { callName, callable } from '../../../../shared/trusted.ts'

interface Trusted { link: string; connectionsOn: boolean; contacts: Array<{ userId: string; name: string; status: string }> }

export function CallWho({ onPick, glass }: { onPick: (to?: Callee) => void; glass?: boolean }) {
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
        {people.map((p) => (
          <MenuItem key={p.userId} onSelect={() => onPick({ userId: p.userId, name: p.name })}>{callName(p)}</MenuItem>
        ))}
      </MenuContent>
    </MenuRoot>
  )
}

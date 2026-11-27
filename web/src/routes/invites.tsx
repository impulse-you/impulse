// The Invites popup (R1.7): skip the waitlist; used and left with a progress
// bar; copy the link.
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Copy } from 'lucide-react'
import { api } from '@/lib/api'
import { DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { LoadError, Progress } from '@/components/ui/misc'
import { attempt } from '@/components/ui/toast'

export function InvitesDialog() {
  const q = useQuery({ queryKey: ['invites'], queryFn: () => api<{ link: string; used: number; total: number; open?: boolean }>('/invites') })
  const [copied, setCopied] = useState(false)
  const d = q.data
  return (
    <DialogContent title="Invite friends" description={d?.open === false ? 'Friends who open your link skip the waitlist and get in right away.' : 'Anyone can sign up for Impulse. If you like it, share your link with friends.'}>
      {d ? (
        <div className="space-y-5">
          <div>
            <div className="mb-2 flex justify-between text-sm">
              <span>{d.used} used</span>
              <span className="text-ink-soft">{d.total - d.used} left</span>
            </div>
            <Progress value={d.total ? (d.used / d.total) * 100 : 0} label={`Invites used: ${d.used} of ${d.total}`} />
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-line bg-white p-1.5 pl-3">
            <span className="flex-1 truncate text-sm">{d.link}</span>
            <Button
              size="sm"
              onClick={() =>
                void attempt(async () => {
                  await navigator.clipboard.writeText(d.link)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                }, 'Invite link copied')
              }
            >
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
        </div>
      ) : q.isError ? (
        <LoadError what="your invites" retry={() => void q.refetch()} busy={q.isFetching} />
      ) : (
        <div role="status" aria-busy="true" className="space-y-4">
          <span className="sr-only">Loading</span>
          <div className="skeleton h-2 w-full" />
          <div className="skeleton h-11 w-full rounded-xl" />
        </div>
      )}
    </DialogContent>
  )
}

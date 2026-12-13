// The Invites popup (R1.7): the person's link, which any number of friends can
// use, how many have joined with it, and a button to copy it.
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Copy } from 'lucide-react'
import { api } from '@/lib/api'
import { DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { LoadError } from '@/components/ui/misc'
import { attempt } from '@/components/ui/toast'

export function InvitesDialog() {
  const q = useQuery({ queryKey: ['invites'], queryFn: () => api<{ link: string; used: number; open?: boolean }>('/invites') })
  const [copied, setCopied] = useState(false)
  const d = q.data
  return (
    <DialogContent title="Invite friends" description={d?.open === false ? 'Friends who open your link skip the waitlist and get in right away.' : 'Anyone can sign up for Impulse. If you like it, share your link with friends.'}>
      {d ? (
        <div className="space-y-5">
          <p className="text-small text-ink-soft">
            Share it with as many people as you like.{d.used ? ` ${d.used} ${d.used === 1 ? 'friend has' : 'friends have'} joined with your link.` : ''}
          </p>
          <div className="flex items-center gap-2 rounded-card border border-line bg-surface p-1.5 pl-3">
            <span className="flex-1 truncate text-small">{d.link}</span>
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
          <div className="skeleton h-4 w-3/4" />
          <div className="skeleton h-11 w-full rounded-card" />
        </div>
      )}
    </DialogContent>
  )
}

// An invite link: shows whose it is and whether it still has room (R1.8),
// then sign-up with the code remembered.
import { useEffect } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { AuthShell } from '@/components/shell'

const STATES: Record<string, { title: string; body: string }> = {
  used_up: { title: 'This invite is used up', body: 'Everyone this link could bring in has joined. Ask for a new invite, or join the waitlist.' },
  referral_limit: { title: 'Referral limit reached', body: 'This link has reached its limit. You can still join the waitlist.' },
  at_capacity: { title: "We're at capacity", body: "We're letting people in a few at a time. Sign up and you'll get a text when a spot opens." },
}

export function Invite() {
  const { code } = useParams({ strict: false }) as { code: string }
  const q = useQuery({ queryKey: ['invite', code], queryFn: () => api<{ state: string; from: string | null }>(`/invites/${code}`) })
  useEffect(() => {
    if (q.data?.state === 'open') sessionStorage.setItem('impulse-invite', code)
  }, [q.data, code])
  if (q.isLoading) return null
  const s = q.data && q.data.state !== 'open' ? STATES[q.data.state] : undefined
  return (
    <AuthShell
      title={q.isError ? 'This invite link is not valid' : s ? s.title : `${q.data?.from ?? 'A friend'} invited you to Impulse`}
      subtitle={q.isError ? 'Check the link, or join the waitlist.' : s ? s.body : 'Sign up with your phone number to skip the waitlist.'}
    >
      <Button asChild size="lg" className="w-full">
        <Link to="/start">{s || q.isError ? 'Join the waitlist' : 'Accept invite'}</Link>
      </Button>
    </AuthShell>
  )
}

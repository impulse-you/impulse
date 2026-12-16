// An invite link: shows whose it is and whether it still has room (R1.8),
// then sign-up with the code remembered.
import { useEffect } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { AuthShell, AuthSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { SIGNUP_CLOSED } from '../../../shared/signin.ts'

// What the page says when the invite itself can't be used (a person's own link never runs out; a campaign
// link can). `open` is whether anyone can sign up without one.
const STATES: Record<string, { title: string; body: (open: boolean) => string }> = {
  referral_limit: { title: 'Referral limit reached', body: (open) => (open ? 'This link has reached its limit. You can still sign up without it.' : 'This link has reached its limit. You can still join the waitlist.') },
  closed: { title: 'Sign-up is closed', body: () => SIGNUP_CLOSED },
  at_capacity: { title: "We're at capacity", body: () => "We're letting people in a few at a time. Sign up and you'll get a text when a spot opens." },
}

export function Invite() {
  const { code } = useParams({ strict: false }) as { code: string }
  const q = useQuery({ queryKey: ['invite', code], queryFn: () => api<{ state: string; from: string | null; signup?: boolean }>(`/invites/${code}`) })
  useEffect(() => {
    if (q.data?.state === 'open') sessionStorage.setItem('impulse-invite', code)
  }, [q.data, code])
  useTitle('Your invite')
  if (q.isLoading) return <AuthSkeleton />
  const s = q.data && q.data.state !== 'open' ? STATES[q.data.state] : undefined
  const open = q.data?.signup !== false
  return (
    <AuthShell
      title={q.isError ? 'This invite link is not valid' : s ? s.title : `${q.data?.from ?? 'A friend'} invited you to Impulse`}
      subtitle={q.isError ? 'Check the link. You can also sign up without it.' : s ? s.body(open) : open ? 'Sign up with your phone number to get started.' : 'Sign up with your phone number to skip the waitlist.'}
    >
      {/* While sign-up is closed there is nowhere to send them: the sign-in page would refuse a new number. */}
      {q.data?.state === 'closed' ? null : (
        <Button asChild size="lg" className="w-full">
          <Link to="/start">{s || q.isError ? (open || q.isError ? 'Sign up' : 'Join the waitlist') : 'Accept invite'}</Link>
        </Button>
      )}
    </AuthShell>
  )
}

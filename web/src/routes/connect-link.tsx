// A shared connect link (R10.1): send its owner a connection request. New
// to Impulse? The same link signs you up first (R10.3).
import { useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { AuthShell, AuthSkeleton, signedOut, useMe } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { Button } from '@/components/ui/button'
import { ErrorText, Spinner } from '@/components/ui/misc'

export function ConnectLink() {
  const { token } = useParams({ strict: false }) as { token: string }
  const navigate = useNavigate()
  const me = useMe()
  const link = useQuery({ queryKey: ['c', token], queryFn: () => api<{ name: string; self: boolean }>(`/c/${token}`), retry: false })
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useTitle('Connect')
  if (link.isLoading || me.isLoading) return <AuthSkeleton />
  if (link.isError) return <AuthShell title="This link has expired" subtitle="Ask for a new one." children={null} />
  const first = link.data!.name.split(' ')[0]
  if (sent) return <AuthShell title="Request sent" subtitle={`${first}'s Impulse will ask them. You'll hear from yours when they accept.`}><CheckCircle2 className="size-10 text-good" aria-hidden /></AuthShell>
  if (signedOut(me.error))
    return (
      <AuthShell title={`Connect with ${first}`} subtitle={`So your Impulse and ${first}'s can coordinate: find times, share plans, pass messages. Each of you decides what the other may see.`}>
        <Button size="lg" className="w-full" onClick={() => void navigate({ to: '/signin', search: { next: `/c/${token}` } })}>
          Sign in or sign up to continue
        </Button>
      </AuthShell>
    )
  return (
    <AuthShell title={`Connect with ${first}`} subtitle={`${first} will be asked to accept. Nothing is shared until each of you says what the other may see.`}>
      <div className="space-y-3">
        <ErrorText>{error}</ErrorText>
        <Button
          size="lg"
          className="w-full"
          disabled={link.data!.self}
          aria-busy={busy}
          onClick={async () => {
            if (busy) return
            setBusy(true)
            setError(undefined)
            try {
              await api(`/c/${token}`, {})
              setSent(true)
            } catch (e) {
              setError(e instanceof ApiError ? e.message : 'Something went wrong.')
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? <Spinner /> : null} {link.data!.self ? 'This is your own link' : `Send ${first} a request`}
        </Button>
        <Button asChild variant="ghost" className="w-full"><Link to="/connections">Go to your connections</Link></Button>
      </div>
    </AuthShell>
  )
}

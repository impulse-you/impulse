// Who can open a page Impulse made (R13.8): its owner chooses between only
// themselves and anyone with the link, and copies the link from here. The
// page itself links to this screen, for its owner only.
import { useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '@/lib/api'
import { AuthShell, AuthSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy'
import { ErrorText } from '@/components/ui/misc'

type Shared = { title: string; public: boolean; link: string }

export function PageShare() {
  const { id } = useParams({ strict: false }) as { id: string }
  const qc = useQueryClient()
  const page = useQuery({ queryKey: ['page', id], queryFn: () => api<Shared>(`/pages/${id}`), retry: false })
  const set = useMutation({
    mutationFn: (open: boolean) => api<{ public: boolean }>(`/pages/${id}`, { public: open }),
    onSuccess: (r) => qc.setQueryData<Shared>(['page', id], (d) => (d ? { ...d, public: r.public } : d)),
  })
  useTitle('Share')
  if (page.isLoading) return <AuthSkeleton />
  if (page.isError) return <AuthShell title="This page isn’t here" subtitle="The link may be old, or the page may belong to someone else." children={null} />
  const d = page.data!
  const choice = (open: boolean, label: string) => (
    <Button
      variant={d.public === open ? 'default' : 'outline'}
      className="flex-1"
      aria-pressed={d.public === open}
      disabled={set.isPending}
      onClick={() => d.public !== open && set.mutate(open)}
    >
      {label}
    </Button>
  )
  return (
    <AuthShell title="Share" subtitle={d.title}>
      <div className="space-y-5">
        <div>
          <p id="who" className="mb-2 text-sm text-ink-soft">Who can open it</p>
          <div role="group" aria-labelledby="who" className="flex gap-2">
            {choice(false, 'Only me')}
            {choice(true, 'Anyone with the link')}
          </div>
          <p className="mt-2 text-sm text-ink-soft">{d.public ? 'Anyone you send the link to can open it. No sign-in needed.' : 'Only you can open it, signed in. Anyone else is asked to sign in and is turned away.'}</p>
        </div>
        <ErrorText>{set.error ? (set.error instanceof ApiError ? set.error.message : 'Something went wrong.') : undefined}</ErrorText>
        <div className="flex items-center gap-2 border-y border-line py-2">
          <span className="min-w-0 flex-1 truncate text-sm">{d.link.replace(/^https?:\/\//, '')}</span>
          <CopyButton value={d.link} what="link" />
        </div>
        <Button asChild variant="ghost" className="w-full">
          <a href={`/p/${id}`}>Back to the page</a>
        </Button>
      </div>
    </AuthShell>
  )
}

import { useEffect, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BarChart3, KeyRound, LogOut, Settings, Ticket, Users } from 'lucide-react'
import { api, ApiError, type Me } from '@/lib/api'
import { contentShown } from '@/lib/rum'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import { InvitesDialog } from '@/routes/invites'
import { cn } from '@/lib/utils'

export function Logo({ className }: { className?: string }) {
  return <img src="/brand/impulse-logotype-ink.svg" alt="Impulse" className={cn('h-8 w-auto', className)} />
}

/** The centred card used by sign-in, profile and the channel step. */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-5 pb-10 pt-[12vh]">
      <a href="https://impulse.you" className="mb-10">
        <Logo className="h-10" />
      </a>
      <div className="w-full max-w-sm">
        <h1 className="font-serif text-3xl leading-tight">{title}</h1>
        {subtitle ? <p className="mt-2 text-ink-soft">{subtitle}</p> : null}
        <div className="mt-7">{children}</div>
      </div>
    </div>
  )
}

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), retry: false })
}

const NAV = [
  { to: '/vault', label: 'Vault', icon: KeyRound },
  { to: '/connections', label: 'Connections', icon: Users },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const

/** Phones: the sections as a tab bar along the bottom, within thumb reach. */
function TabBar() {
  const tab = 'flex flex-1 flex-col items-center gap-1 py-2 text-[11px] text-ink-soft'
  return (
    <nav data-bottom-nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden" aria-label="Sections">
      {NAV.map((n) => (
        <Link key={n.to} to={n.to} className={tab} activeProps={{ className: '!text-ink font-medium' }}>
          <n.icon className="size-5" aria-hidden />
          {n.label}
        </Link>
      ))}
      <Dialog>
        <DialogTrigger className={tab}>
          <Ticket className="size-5" aria-hidden />
          Invites
        </DialogTrigger>
        <InvitesDialog />
      </Dialog>
    </nav>
  )
}

/** The shape of a page while its data is on the way: something to look at instead of an empty screen. */
export function PageSkeleton({ sections = 3 }: { sections?: number }) {
  return (
    <div role="status" aria-busy="true" className="space-y-10">
      <span className="sr-only">Loading</span>
      <div className="skeleton h-9 w-40" />
      {Array.from({ length: sections }, (_, i) => (
        <div key={i} className="space-y-3">
          <div className="skeleton h-6 w-32" />
          <RowsSkeleton rows={i === 0 ? 4 : 3} />
        </div>
      ))}
    </div>
  )
}

/** Rows of a card that are still loading. */
export function RowsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="divide-y divide-line rounded-2xl border border-line bg-white" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
          <div className="space-y-2">
            <div className="skeleton h-4 w-28" />
            <div className="skeleton h-3 w-44" />
          </div>
          <div className="skeleton h-8 w-16 rounded-full" />
        </div>
      ))}
    </div>
  )
}

/** The signed-in workspace: Vault, Connections, Settings and the Invites popup, plus the account menu. */
export function WorkspaceShell({ children }: { children: ReactNode }) {
  const me = useMe()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const u = me.data?.user
  // Not signed in is one thing; the server not answering (a tunnel, a train) is another, and must not throw
  // a signed-in person back to the sign-in page.
  const signedOut = me.error instanceof ApiError && me.error.status === 401
  const needsProfile = !!u && (!u.name || !u.email)
  useEffect(() => {
    if (signedOut) void navigate({ to: '/signin', search: { next: window.location.pathname } })
    else if (needsProfile) void navigate({ to: '/profile' })
  }, [signedOut, needsProfile, navigate])
  useEffect(() => {
    if (u) contentShown()
  }, [u])
  if (signedOut || needsProfile) return null
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b border-line bg-paper/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-6 px-5 sm:h-16 sm:justify-start">
          <Link to="/settings" aria-label="Impulse">
            <Logo />
          </Link>
          <nav className="hidden flex-1 items-center gap-1 text-sm sm:flex" aria-label="Sections">
            {NAV.map((n) => (
              <Link key={n.to} to={n.to} className="rounded-full px-3 py-1.5 text-ink-soft hover:bg-mist hover:text-ink" activeProps={{ className: 'bg-mist !text-ink font-medium' }}>
                {n.label}
              </Link>
            ))}
            <Dialog>
              <DialogTrigger className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-ink-soft hover:bg-mist hover:text-ink">
                <Ticket className="size-4" /> Invites
              </DialogTrigger>
              <InvitesDialog />
            </Dialog>
          </nav>
          <MenuRoot>
            <MenuTrigger className="flex size-9 items-center justify-center rounded-full bg-ink text-sm font-medium text-paper" aria-label="Account menu">
              {(u?.name ?? '·').slice(0, 1).toUpperCase()}
            </MenuTrigger>
            <MenuContent>
              <div className="px-3 py-2 text-sm">
                <div className="font-medium">{u?.name}</div>
                <div className="text-ink-soft">{u?.phone}</div>
              </div>
              {me.data?.admin ? (
                <MenuItem onSelect={() => navigate({ to: '/admin' })}>
                  <BarChart3 className="size-4" /> Dashboard
                </MenuItem>
              ) : null}
              <MenuItem
                onSelect={async () => {
                  await api('/auth/signout', {})
                  qc.clear()
                  navigate({ to: '/signin' })
                }}
              >
                <LogOut className="size-4" /> Sign out
              </MenuItem>
            </MenuContent>
          </MenuRoot>
        </div>
      </header>
      {u?.status === 'waitlist' ? (
        <div className="border-b border-line bg-mist px-5 py-2.5 text-center text-sm text-ink-soft">You're on the waitlist. We'll text you the moment your spot opens.</div>
      ) : null}
      <main id="main" className="mx-auto max-w-4xl px-5 pb-28 pt-6 sm:py-8">
        {u ? (
          children
        ) : me.isError ? (
          <div role="alert" className="mx-auto max-w-sm py-16 text-center">
            <h1 className="font-serif text-2xl">Can't reach Impulse</h1>
            <p className="mt-2 text-ink-soft">Check your connection and try again.</p>
            <Button className="mt-6" onClick={() => void me.refetch()} disabled={me.isFetching}>
              {me.isFetching ? 'Trying…' : 'Try again'}
            </Button>
          </div>
        ) : (
          <PageSkeleton />
        )}
      </main>
      <TabBar />
    </div>
  )
}

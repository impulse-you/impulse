import { habits } from '@/lib/habits'
import { useEffect, useState, type ReactNode } from 'react'
import { setTitleCount } from '@/lib/page'
import { Link, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BarChart3, KeyRound, ListChecks, LogOut, MessageCircle, Settings, Ticket, Users } from 'lucide-react'
import { api, ApiError, type Me } from '@/lib/api'
import { contentShown } from '@/lib/rum'
import { visitor } from '@/lib/boot'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import { attempt } from '@/components/ui/toast'
import { InstallDialogs } from '@/components/install'
import { InvitesDialog } from '@/routes/invites'
import { cn } from '@/lib/utils'
import { clearCaches, readListCache } from '@/lib/chat-cache'
import { MiniPlayer } from '@/components/chat/mini-player'
import { canChat } from '@/lib/install'
import { PasskeyOffer } from '@/components/passkey-offer'
import { onLive, SLOW_LIST_MS, startLive, useLiveState } from '@/lib/live'

// The tab bar's height follows the phone (styles.css): set before the first paint so nothing moves.
if (typeof document !== 'undefined' && habits() === 'ios') document.documentElement.classList.add('on-iphone')

/** The wordmark. Its size is given, so the page does not shift when it loads. */
export function Logo({ className }: { className?: string }) {
  // The ink wordmark on paper; the paper one when the app is dark.
  return (
    <>
      <img src="/brand/impulse-logotype-ink.svg" alt="Impulse" width={2708} height={965} className={cn('h-8 w-auto dark:hidden', className)} />
      <img src="/brand/impulse-logotype-paper.svg" alt="Impulse" width={2708} height={965} className={cn('hidden h-8 w-auto dark:block', className)} />
    </>
  )
}

/** The centred card used by sign-in, profile, the channel step and the secure links. */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-5 pb-[calc(2.5rem+env(safe-area-inset-bottom))] pt-[max(12vh,env(safe-area-inset-top))]">
      <header className="mb-10">
        <a href="https://impulse.you" aria-label="Impulse home" className="block rounded-small">
          <Logo className="h-10" />
        </a>
      </header>
      <main id="main" className="w-full max-w-sm">
        {/* Centred under the centred logo and above full-width buttons; form labels below stay left-aligned. */}
        <h1 className="text-balance text-center font-serif text-title leading-tight">{title}</h1>
        {subtitle ? <p className="mt-2 text-pretty text-center leading-relaxed text-ink-soft">{subtitle}</p> : null}
        <div className="mt-7">{children}</div>
      </main>
    </div>
  )
}

/** The same card while its content is on the way. */
export function AuthSkeleton() {
  return (
    <div className="flex min-h-dvh flex-col items-center px-5 pb-[calc(2.5rem+env(safe-area-inset-bottom))] pt-[max(12vh,env(safe-area-inset-top))]">
      <header className="mb-10">
        <Logo className="h-10" />
      </header>
      <main id="main" role="status" aria-busy="true" className="w-full max-w-sm space-y-4">
        <span className="sr-only">Loading</span>
        <div className="skeleton mx-auto h-9 w-3/4" />
        <div className="skeleton h-4 w-full" />
        <div className="skeleton mt-7 h-12 w-full rounded-full" />
      </main>
    </div>
  )
}

export function useMe() {
  // When the server has already said nobody is signed in, that is the answer, without a second trip to hear it.
  return useQuery({ queryKey: ['me'], queryFn: () => (visitor.signedOut ? Promise.reject(new ApiError('Please sign in.', 401, {})) : api<Me>('/me')), retry: false })
}
/** Whether an error means "not signed in", as opposed to the server not answering. */
export const signedOut = (err: unknown) => err instanceof ApiError && err.status === 401

const SECTIONS = [
  { to: '/tasks', label: 'Tasks', icon: ListChecks },
  { to: '/vault', label: 'Vault', icon: KeyRound },
  { to: '/connections', label: 'Connections', icon: Users },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const
/** Chat comes first wherever it is offered (lib/install.ts): the list on a phone, the conversation on a computer. */
const nav = (phone: boolean) => (canChat() ? [{ to: phone ? '/chats' : '/chat', label: 'Chats', icon: MessageCircle } as const, ...SECTIONS] : SECTIONS)

/**
 * Phones: the sections as a tab bar along the bottom, within thumb reach. Its height is fixed (60px, plus the
 * phone's home-indicator inset), because the page leaves exactly that much room for it: see the main area.
 */
/**
 * How many messages wait unread, counted as the app's icon counts them (not muted, not archived), from the chats
 * list Chat already keeps fresh. Shown on the Chats tab on a phone and before the tab's title on a computer.
 */
function useUnread(chatty: boolean): number {
  // On Chat's own pages, the same saved copy the Chats list starts from: this query is made first (the shell is drawn
  // before the list), and a query takes its first data only from whoever makes it, so without it the list would wait
  // on the server. Elsewhere only the total is asked for, not the whole list (review of PR #243).
  // Both are asked for again when the tab's live stream says a chat changed (useLiveChats); only while it cannot
  // connect are they asked for on a timer.
  const slow = useLiveState() === 'down' ? SLOW_LIST_MS : false
  const list = useQuery({ queryKey: ['chats'], queryFn: () => api<{ chats: Array<{ unread: number; muted: boolean; archived: boolean }> }>('/chats'), enabled: canChat() && chatty, refetchInterval: slow, initialData: () => readListCache<{ chats: Array<{ unread: number; muted: boolean; archived: boolean }> }>(), initialDataUpdatedAt: 0 })
  const total = useQuery({ queryKey: ['chat-unread'], queryFn: () => api<{ unread: number }>('/chat/unread'), enabled: canChat() && !chatty, refetchInterval: slow })
  const listed = (list.data?.chats ?? []).reduce((t, c) => t + (c.muted || c.archived ? 0 : c.unread), 0)
  const n = chatty ? listed : (total.data?.unread ?? listed)
  useEffect(() => setTitleCount(n), [n])
  return n
}

/**
 * Holds the tab's live stream while someone is signed in, and asks for the chats list and the unread count again when
 * it says something changed. Changes that come together (a reply in several messages) are asked for once.
 */
function useLiveChats(on: boolean) {
  const qc = useQueryClient()
  useEffect(() => {
    if (!on) return
    let timer: number | undefined
    const stop = startLive()
    const off = onLive(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ['chats'] }).catch(() => {})
        void qc.invalidateQueries({ queryKey: ['chat-unread'] }).catch(() => {})
      }, 100)
    })
    return () => {
      window.clearTimeout(timer)
      off()
      stop()
    }
  }, [on, qc])
}

function TabBar({ unread }: { unread: number }) {
  // The same bar under every page, the Chats list included: Chat is part of Impulse (issue #242).
  const tab = 'relative flex h-full flex-1 flex-col items-center justify-center gap-1 text-fine/[inherit] text-ink-soft'
  return (
    <nav data-bottom-nav data-edge-bar className={cn('fixed inset-x-0 bottom-0 z-30 flex h-[calc(var(--tab-h)+var(--tab-under))] border-t pb-[calc(var(--tab-under)-var(--tab-lift))] backdrop-blur sm:hidden', 'border-line bg-paper/95')} aria-label="Sections">
      {nav(true).map((n) => (
        <Link key={n.to} to={n.to} className={tab} activeProps={{ className: '!text-ink font-semibold' }}>
          <n.icon className="size-5" aria-hidden />
          {n.label}
          {n.label === 'Chats' && unread ? (
            <span className="absolute left-1/2 top-1.5 ml-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-ink px-1 text-fine/[inherit] font-semibold text-paper" aria-label={`${unread} unread`}>
              {unread > 99 ? '99+' : unread}
            </span>
          ) : null}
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
export function RowsSkeleton({ rows = 3, bare }: { rows?: number; bare?: boolean }) {
  const lines = Array.from({ length: rows }, (_, i) => (
    <div key={i} className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
      <div className="space-y-2">
        <div className="skeleton h-4 w-28" />
        <div className="skeleton h-3 w-44" />
      </div>
      <div className="skeleton h-8 w-16 rounded-full" />
    </div>
  ))
  // `bare` is for inside a card that is already drawn.
  if (bare) return <div role="status" aria-busy="true" className="divide-y divide-line"><span className="sr-only">Loading</span>{lines}</div>
  return <div className="divide-y divide-line/70 rounded-card bg-surface card-ring" aria-hidden>{lines}</div>
}

/** The signed-in workspace: Vault, Connections, Settings and the Invites popup, plus the account menu. */
export function WorkspaceShell({ children }: { children: ReactNode }) {
  const me = useMe()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const u = me.data?.user
  // Not signed in is one thing; the server not answering (a tunnel, a train) is another, and must not throw
  // a signed-in person back to the sign-in page.
  const [header, setHeader] = useState<HTMLElement | null>(null)
  const out = signedOut(me.error)
  const needsProfile = !!u && (!u.name || !u.email)
  useEffect(() => {
    if (out) void navigate({ to: '/signin', search: { next: window.location.pathname } })
    else if (needsProfile) void navigate({ to: '/profile' })
  }, [out, needsProfile, navigate])
  useEffect(() => {
    if (u) contentShown()
  }, [u])
  // Once the page is up and the browser is idle, fetch the other pages' code and data, so moving between
  // Vault, Connections and Settings is instant.
  const router = useRouter()
  const signedIn = !!u
  useEffect(() => {
    if (!signedIn) return
    const warm = () => {
      for (const to of [...(canChat() ? (['/chat'] as const) : []), '/settings', '/vault', '/connections'] as const) void router.preloadRoute({ to }).catch(() => {})
      for (const key of ['vault', 'connections', 'groups', 'passkeys', 'usage', 'connectors']) void qc.prefetchQuery({ queryKey: [key], queryFn: () => api(`/${key}`), staleTime: 60_000 })
    }
    const idle = (window as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback
    const t = idle ? idle(warm, { timeout: 3000 }) : window.setTimeout(warm, 1200)
    return () => (idle ? (window as { cancelIdleCallback?: (n: number) => void }).cancelIdleCallback?.(t) : window.clearTimeout(t))
  }, [signedIn, router, qc])
  // Chat has a frame of its own: on a phone the conversation is the whole screen (its own header, no bars),
  // as WhatsApp's is, and the list keeps only the bottom bar; on a computer it fills the space under the bar.
  const path = useRouterState({ select: (st) => st.location.pathname })
  const talking = /^\/chat(\/|$)/.test(path)
  const listing = path === '/chats'
  const chatty = talking || listing
  const unread = useUnread(chatty)
  useLiveChats(signedIn && canChat())
  if (out || needsProfile) return null
  return (
    <div className={cn('min-h-dvh', chatty ? 'h-dvh overflow-hidden sm:flex sm:flex-col' : '')}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      {/* Fixed to the screen, like the bottom bar: a sticky bar moves with the page when a browser pulls or
          bounces it at the top (the installed app does not), so in the browser it slid down with the content. */}
      <header ref={setHeader} data-edge-bar className={cn('fixed inset-x-0 top-0 z-30 border-b border-line bg-paper/85 pt-[env(safe-area-inset-top)] backdrop-blur', chatty ? 'hidden sm:block' : '')}>
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-6 px-5 sm:h-16 sm:justify-start">
          <Link to="/settings" aria-label="Impulse, your workspace" className="rounded-small">
            <Logo />
          </Link>
          <nav className="hidden flex-1 items-center gap-1 text-small sm:flex" aria-label="Sections">
            {nav(false).map((n) => (
              <Link key={n.to} to={n.to} className="rounded-full px-3 py-2 text-ink-soft hover:bg-mist hover:text-ink" activeProps={{ className: 'bg-mist !text-ink font-medium' }}>
                {n.label}
              </Link>
            ))}
            <Dialog>
              <DialogTrigger className="flex items-center gap-1.5 rounded-full px-3 py-2 text-ink-soft hover:bg-mist hover:text-ink">
                <Ticket className="size-4" aria-hidden /> Invites
              </DialogTrigger>
              <InvitesDialog />
            </Dialog>
          </nav>
          <MenuRoot>
            <MenuTrigger className="flex size-10 items-center justify-center rounded-full bg-ink text-small font-medium text-paper transition-colors hover:bg-ink/90" aria-label="Account menu">
              <span aria-hidden>{(u?.name ?? '·').slice(0, 1).toUpperCase()}</span>
            </MenuTrigger>
            <MenuContent within={header}>
              <div className="px-3 py-2 text-small">
                <div className="font-medium">{u?.name}</div>
                <div className="text-ink-soft">{u?.phone}</div>
              </div>
              {me.data?.admin ? (
                <MenuItem onSelect={() => void navigate({ to: '/admin' })}>
                  <BarChart3 className="size-4" aria-hidden /> Dashboard
                </MenuItem>
              ) : null}
              <MenuItem
                onSelect={() =>
                  void attempt(async () => {
                    await api('/auth/signout', {})
                    qc.clear()
                    clearCaches()
                    // A full load, so nothing of the signed-in page is left in memory.
                    window.location.assign('/signin')
                  })
                }
              >
                <LogOut className="size-4" aria-hidden /> Sign out
              </MenuItem>
            </MenuContent>
          </MenuRoot>
        </div>
      </header>
      {/* Holds the top bar's place, so the page starts below it. The same box as the bar: notch, height, border. */}
      <div aria-hidden className={cn('shrink-0 border-b border-transparent pt-[env(safe-area-inset-top)]', chatty ? 'hidden sm:block' : '')}><div className="h-14 sm:h-16" /></div>
      <InstallDialogs installed={u ? !!u.appInstalled : undefined} />
      {u ? <PasskeyOffer /> : null}
      {u?.status === 'waitlist' ? (
        <div role="status" className="border-b border-line bg-mist px-5 py-2.5 text-center text-small text-ink-soft">
          You're on the waitlist. We'll text you the moment your spot opens.
        </div>
      ) : null}
      {/* Under the last thing on a page there is the same 40px as between two sections (space-y-10 on each page),
          on every screen. Phones add the bottom bar: 60px plus the home-indicator inset. */}
      <main id="main" tabIndex={-1} className={chatty ? cn('min-h-0 outline-none sm:flex-1', listing ? 'h-[calc(100dvh-var(--tab-h)-var(--tab-under))]' : 'h-dvh sm:h-auto') : 'mx-auto max-w-4xl px-5 pb-[calc(2.5rem+var(--tab-h)+var(--tab-under))] pt-6 outline-none sm:pb-10 sm:pt-8'}>
        {u ? (
          <>
            {/* A voice note still playing after its chat was left (Chat's own screens show it themselves). */}
            {chatty ? null : <MiniPlayer className="-mx-5 mb-4 rounded-none sm:mx-0 sm:rounded-card" />}
            {children}
          </>
        ) : me.isError ? (
          <div role="alert" className="mx-auto max-w-sm py-16 text-center">
            <h1 className="font-serif text-heading">Can't reach Impulse</h1>
            <p className="mt-2 text-ink-soft">Check your connection and try again.</p>
            <Button className="mt-6" onClick={() => void me.refetch()} aria-busy={me.isFetching}>
              {me.isFetching ? 'Trying…' : 'Try again'}
            </Button>
          </div>
        ) : (
          <PageSkeleton />
        )}
      </main>
      {talking ? null : <TabBar unread={unread} />}
    </div>
  )
}

// "Make Impulse yours" (R1.13): the step after the profile. It offers the one connection that makes Impulse
// personal, says what Impulse does with each part of Google, and lets the person go on without it. Google's
// answer comes back here (the connect link carries this page as its `back`): connected, a moment to say so and
// on to Say hi; refused or failed, a kind word and both choices again. Anyone with Google connected already goes
// straight on. Impulse is used from the app the person messages, so the step never leads into the in-app chat.
import { useEffect, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Calendar, Contact, HardDrive, Mail } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Spinner } from '@/components/ui/misc'
import { AuthSkeleton, signedOut, useMe } from '@/components/shell'
import { ImpulseAvatar } from '@/components/chat/wa-icons'
import { useTitle } from '@/lib/page'
import { contentShown } from '@/lib/rum'
import { afterStep, stepNext, stepPath } from '@/lib/first-run'

/** What Impulse does with each part, said as what it does for them. The icons are the ones Settings shows. */
const PARTS = [
  { key: 'mail', name: 'Gmail', icon: Mail, does: 'Points out the emails that need you' },
  { key: 'calendar', name: 'Calendar', icon: Calendar, does: "Gets you ready for what's coming up" },
  { key: 'contacts', name: 'Contacts', icon: Contact, does: "Knows who you're talking about" },
  { key: 'drive', name: 'Drive', icon: HardDrive, does: 'Finds, writes and shares your docs' },
] as const

/** Google's answer, said kindly. The address's own words are never shown. */
function whatHappened(error: string): string {
  if (error === 'access_denied') return "Google wasn't connected. You can try again, or do it later in Settings."
  if (error === 'expired') return 'That took a little too long. Please try again.'
  return "Google couldn't connect just now. Please try again."
}

/**
 * Impulse's own "im" with the four parts of Google around it, quietly, in the icons Settings uses. Google's own
 * mark stays off the page while its verification review is open: beside "Continue with Google", which is not
 * Google's branded button, it is not worth the risk. Once connected, each part the person allowed (they can untick
 * any on Google's screen) turns green, as Settings shows them.
 */
function Mark({ done, allowed }: { done: boolean; allowed: Set<string> }) {
  const tile = (p: (typeof PARTS)[number]) => (
    <span key={p.key} className={`grid size-9 place-items-center rounded-full bg-surface shadow-[0_0_0_1px_rgb(22_23_26/0.07),0_1px_2px_rgb(22_23_26/0.04)] dark:shadow-[0_0_0_1px_var(--color-line)] [&_svg]:size-[17px] ${done && allowed.has(p.key) ? 'text-good' : 'text-ink-soft'}`}>
      <p.icon />
    </span>
  )
  return (
    <div className="flex items-center justify-center gap-2" aria-hidden>
      {PARTS.slice(0, 2).map(tile)}
      <ImpulseAvatar className="mx-1 size-12 rounded-full" />
      {PARTS.slice(2).map(tile)}
    </div>
  )
}

export function ConnectGoogle() {
  const me = useMe()
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { next?: unknown; connected?: unknown; error?: unknown }
  const next = stepNext(search.next)
  const done = search.connected === 'google'
  const error = typeof search.error === 'string' && !done ? search.error : undefined
  const u = me.data?.user
  const out = signedOut(me.error)
  const needsProfile = !!u && (!u.name || !u.email)
  const connectors = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Array<{ id: string; connected: boolean; available: boolean; access?: Record<string, string[]> }> }>('/connectors'), enabled: !!u && !needsProfile })
  const google = connectors.data?.connectors.find((c) => c.id === 'google')
  // Connected already (or Google not offered here): nothing to ask. Just back from connecting, the moment shows first.
  const skip = !done && !!google && (google.connected || !google.available)
  const [leaving, setLeaving] = useState(false)
  // Back from Google's page by the browser's Back button, the page is shown as it was left: not still waiting.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => e.persisted && setLeaving(false)
    window.addEventListener('pageshow', shown)
    return () => window.removeEventListener('pageshow', shown)
  }, [])
  // On to Say hi in Settings (or a link they were following), without this step left behind for Back to return to.
  const onward = afterStep(next)
  const goOn = () => window.location.replace(onward)
  useTitle('Connect Google')
  useEffect(() => {
    if (out) void navigate({ to: '/signin', search: { next: window.location.pathname + window.location.search } })
    else if (needsProfile) void navigate({ to: '/profile', search: { next: stepPath(next) } })
  }, [out, needsProfile, navigate, next])
  useEffect(() => {
    if (skip) window.location.replace(onward)
  }, [skip, onward])
  // A short moment to see it worked, then on.
  useEffect(() => {
    if (!done) return
    const t = window.setTimeout(() => window.location.replace(onward), 1800)
    return () => window.clearTimeout(t)
  }, [done, onward])
  // The server could not be reached: the step is still offered, since Google's own page may work.
  const unreachable = me.isError && !out
  const ready = unreachable || (!!u && !needsProfile && !skip && (done || !!connectors.data || connectors.isError))
  useEffect(() => {
    if (ready) contentShown()
  }, [ready])
  if (out || needsProfile) return null
  if (!ready) return <AuthSkeleton />
  // The frame of sign-in and the profile, with the room above the mark (12% of the screen there) given up first
  // on a short screen, so the whole step fits a phone's browser without scrolling.
  return (
    <div className="flex min-h-dvh flex-col items-center px-5 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top),min(12vh,calc(100dvh-39rem)))]">
      <main id="main" className="w-full max-w-sm">
        <Mark done={done} allowed={new Set(Object.values(google?.access ?? {}).flat())} />
        <h1 className="mt-5 text-balance text-center font-serif text-3xl leading-tight">{done ? 'Google is connected' : 'Make Impulse yours'}</h1>
        <p role="status" className="mt-2 text-balance text-center leading-relaxed text-ink-soft">
          {done ? 'Impulse is getting to know your day.' : error ? whatHappened(error) : 'Connect Google so Impulse can speak up, on WhatsApp or wherever you message it.'}
        </p>
        <Card className="mt-5">
          <ul aria-label="What Impulse does with Google" className="divide-y divide-line/70">
            {PARTS.map((p) => (
              <li key={p.name} className="flex items-center gap-3 px-4 py-2">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-mist text-ink [&_svg]:size-[18px]" aria-hidden>
                  <p.icon />
                </span>
                <span className="min-w-0">
                  <span className="block text-[15px] font-medium leading-5">{p.name}</span>
                  <span className="block text-sm leading-5 text-ink-soft">{p.does}</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <div className="mt-5 space-y-2">
          {done ? (
            <Button size="lg" className="w-full" onClick={goOn}>
              Continue
            </Button>
          ) : (
            <>
              <Button size="lg" className="w-full" aria-busy={leaving} asChild>
                <a href={`/api/connect/google?back=${encodeURIComponent(stepPath(next))}`} onClick={() => setLeaving(true)}>
                  {leaving ? <Spinner /> : null} Continue with Google
                </a>
              </Button>
              <Button size="lg" variant="outline" className="w-full" onClick={goOn}>
                Not now
              </Button>
            </>
          )}
        </div>
        <p className="mt-3 text-balance text-center text-xs leading-relaxed text-ink-faint">
          {done ? 'You can remove it any time in Settings.' : "You choose what to allow on Google's screen, and can remove it any time in Settings."}
        </p>
      </main>
    </div>
  )
}

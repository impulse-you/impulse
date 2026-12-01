import { Link } from '@tanstack/react-router'
import { Logo } from '@/components/shell'
import { useTitle } from '@/lib/page'

/** Shown for any address the app doesn't have. */
export function NotFound() {
  useTitle('Page not found')
  return (
    <div className="flex min-h-dvh flex-col items-center px-5 pb-[max(12vh,env(safe-area-inset-bottom))] pt-[max(12vh,env(safe-area-inset-top))] text-center">
      <header className="mb-12">
        <a href="https://impulse.you" aria-label="Impulse home" className="block rounded-lg">
          <Logo className="h-10" />
        </a>
      </header>
      <main id="main" className="flex flex-col items-center">
      <p className="text-sm tracking-wide text-ink-faint">Error 404</p>
      <h1 className="mt-3 font-serif text-3xl leading-tight sm:text-4xl">This page isn't here.</h1>
      <p className="mt-3 max-w-sm text-ink-soft">The link may be old, or the address may have a typo.</p>
      <div className="mt-8 flex flex-col items-center gap-3">
        <Link to="/settings" className="inline-flex h-11 items-center rounded-full bg-ink px-6 text-sm font-medium text-paper hover:opacity-90">
          Go to your Impulse
        </Link>
        <a href="https://impulse.you" className="inline-flex min-h-10 items-center rounded-lg px-2 text-sm text-ink-soft underline underline-offset-4 hover:text-ink">
          impulse.you
        </a>
      </div>
      </main>
    </div>
  )
}

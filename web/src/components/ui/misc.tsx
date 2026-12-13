import * as React from 'react'
import * as SwitchP from '@radix-ui/react-switch'
import * as ProgressP from '@radix-ui/react-progress'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { cn } from '@/lib/utils'
import { Button } from './button'

/** An on/off switch. Off is drawn dark enough to be seen as a control, not a smudge. */
export function Switch(props: React.ComponentProps<typeof SwitchP.Root>) {
  return (
    <SwitchP.Root {...props} className={cn('relative h-7 w-12 shrink-0 rounded-full bg-field transition-colors data-[state=checked]:bg-on disabled:opacity-50', props.className)}>
      <SwitchP.Thumb className="block size-6 translate-x-0.5 rounded-full bg-paper elevation-flat transition-transform data-[state=checked]:translate-x-[22px]" />
    </SwitchP.Root>
  )
}

/** A bar showing how much of something is used. `label` says what, for anyone not looking at it. */
export function Progress({ value, label }: { value: number; label: string }) {
  const v = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))
  return (
    <ProgressP.Root value={v} aria-label={label} className="h-2 w-full overflow-hidden rounded-full bg-mist">
      <ProgressP.Indicator className="h-full bg-ink transition-transform" style={{ transform: `translateX(-${100 - v}%)` }} />
    </ProgressP.Root>
  )
}

/** A menu that leaves the rest of the page as it is (it does not hide it from screen readers while open). */
export function MenuRoot(props: React.ComponentProps<typeof Menu.Root>) {
  return <Menu.Root modal={false} {...props} />
}
export const MenuTrigger = Menu.Trigger
/** `within` keeps the menu inside a part of the page (the header, say) for screen readers that list page regions. */
export function MenuContent({ children, within, align = 'end', className }: { children: React.ReactNode; within?: HTMLElement | null; align?: 'start' | 'center' | 'end'; className?: string }) {
  // Inside the page's main landmark, so a screen reader's list of regions holds the menu too. Looked up once the
  // page is on screen: a list drawn at once from the phone's copy renders before the main landmark exists.
  const [main, setMain] = React.useState<HTMLElement | null>(null)
  React.useEffect(() => setMain(document.getElementById('main')), [])
  return (
    <Menu.Portal container={within ?? main ?? undefined}>
      <Menu.Content align={align} sideOffset={8} className={cn('z-50 min-w-48 rounded-card border border-line bg-surface p-1 elevation-floating animate-[rise-in_150ms_ease-out]', className)}>
        {children}
      </Menu.Content>
    </Menu.Portal>
  )
}
export function MenuItem({ className, ...props }: React.ComponentProps<typeof Menu.Item>) {
  return <Menu.Item {...props} className={cn('flex min-h-10 cursor-pointer items-center gap-2 rounded-small px-3 py-2 text-small outline-none data-[highlighted]:bg-mist', className)} />
}

export function Spinner({ className }: { className?: string }) {
  return <span role="status" aria-label="Loading" className={cn('inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent', className)} />
}

/** An error beside the thing that failed. It is read out as soon as it appears. */
export function ErrorText({ children, id }: { children?: React.ReactNode; id?: string }) {
  return children ? (
    <p role="alert" id={id} className="text-small text-bad">
      {children}
    </p>
  ) : null
}

/** Something could not be loaded: say so, and offer to try again. */
export function LoadError({ what, retry, busy }: { what: string; retry: () => void; busy?: boolean }) {
  return (
    <div role="alert" className="rounded-card border border-line bg-surface px-4 py-8 text-center">
      <p className="text-small text-ink-soft">Couldn't load {what}. Check your connection and try again.</p>
      <Button size="sm" variant="outline" className="mt-4" onClick={retry} aria-busy={busy}>
        {busy ? 'Trying…' : 'Try again'}
      </Button>
    </div>
  )
}

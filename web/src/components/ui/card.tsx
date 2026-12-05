import * as React from 'react'
import { Link, type LinkComponentProps } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * A group of rows: white on the page, edged with a hairline and the faintest shadow rather than a drawn border.
 * Its first and last rows take its round corners, so a row lit on hover does not show square ones (owner,
 * 2026-12-03).
 */
export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-2xl bg-surface [&>:first-child]:rounded-t-2xl [&>:last-child]:rounded-b-2xl shadow-[0_0_0_1px_rgb(22_23_26/0.07),0_1px_2px_rgb(22_23_26/0.04)] dark:shadow-[0_0_0_1px_var(--color-line)]', className)} {...props} />
}

/** A titled group of rows. The group is named by its heading. */
export function Section({ title, description, action, children }: { title: string; description?: string; action?: React.ReactNode; children: React.ReactNode }) {
  const id = React.useId()
  return (
    <section className="space-y-3" aria-labelledby={id}>
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 id={id} className="font-serif text-xl">
            {title}
          </h2>
          {description ? <p className="mt-0.5 text-sm leading-relaxed text-ink-soft">{description}</p> : null}
        </div>
        {action}
      </div>
      <Card className="divide-y divide-line/70">{children}</Card>
    </section>
  )
}

/**
 * One line of a card: what it is, a detail under it, and its control on the right. The detail wraps onto as
 * many lines as it needs (it used to be cut off with "…" on a phone, mid-sentence). A value that should stay
 * on one line, like a link, asks for `clip`. With `stack`, the control drops below the text on a narrow
 * screen, for controls too wide to sit beside it (a form being edited). With `wide`, for a long detail beside
 * a wide button, the detail on a phone runs under the title and the button at the full width of the row: beside
 * the button it was squeezed into a column a few words wide and ran to five lines.
 */
export function Row({ title, detail, children, clip, stack, wide, icon }: { title: React.ReactNode; detail?: React.ReactNode; children?: React.ReactNode; clip?: boolean; stack?: boolean; wide?: boolean; icon?: React.ReactNode }) {
  if (wide) {
    return (
      <div className="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-3">
        {icon ? <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-mist text-ink sm:row-span-2 [&_svg]:size-[18px]" aria-hidden>{icon}</div> : <div className="sm:row-span-2" />}
        <div className="min-w-0 text-[15px] font-medium sm:self-end">{title}</div>
        {children ? <div className="col-start-3 row-start-1 flex shrink-0 items-center gap-2 sm:row-span-2">{children}</div> : null}
        {detail ? <div className={cn('col-span-2 col-start-2 mt-1 text-sm leading-relaxed text-ink-soft sm:col-span-1 sm:mt-0 sm:self-start', clip ? 'truncate' : 'break-words')}>{detail}</div> : null}
      </div>
    )
  }
  return (
    <div className={cn('flex min-h-14 justify-between gap-x-4 gap-y-3 px-4 py-3', stack ? 'flex-col sm:flex-row sm:items-center' : 'items-center')}>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {icon ? <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-mist text-ink [&_svg]:size-[18px]" aria-hidden>{icon}</div> : null}
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-medium">{title}</div>
          {detail ? <div className={cn('text-sm leading-relaxed text-ink-soft', clip ? 'truncate' : 'break-words')}>{detail}</div> : null}
        </div>
      </div>
      {children ? <div className={cn('flex shrink-0 items-center gap-2', stack && 'max-sm:w-full')}>{children}</div> : null}
    </div>
  )
}

/**
 * A line of a card that opens a page of its own (Settings' Reminders and routines, General and the rest): what it
 * is, a line saying what is inside ("3 things scheduled", "Asks before paying"), and a chevron. A real link, so Tab reaches it, a screen reader reads it
 * as a link and a middle click opens it in a new tab. It lights on hover like the app's other clickable rows, and
 * on a press on a phone. Put straight in a Card, so the first and last take its round corners.
 */
export function LinkRow({ icon, title, detail, className, ...link }: { icon?: React.ReactNode; title: React.ReactNode; detail?: React.ReactNode; className?: string } & Omit<LinkComponentProps<'a'>, 'children' | 'className' | 'title'>) {
  return (
    <Link {...link} className={cn('flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-mist/60 focus-visible:-outline-offset-2 active:bg-mist/60', className)}>
      {icon ? <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-mist text-ink [&_svg]:size-[18px]" aria-hidden>{icon}</div> : null}
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-medium">{title}</div>
        {detail ? <div className="truncate text-sm text-ink-soft">{detail}</div> : null}
      </div>
      <ChevronRight className="size-5 shrink-0 text-ink-faint" aria-hidden />
    </Link>
  )
}

/** An empty group: one quiet line, not a tall box. */
export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-3.5 text-sm text-ink-faint">{children}</div>
}

/** A small label beside a title: "Beta", "Coming soon". */
export function Tag({ children }: { children: React.ReactNode }) {
  return <span className="ml-2 inline-flex items-center rounded-full bg-mist px-2 py-0.5 align-middle text-xs font-normal text-ink-soft">{children}</span>
}

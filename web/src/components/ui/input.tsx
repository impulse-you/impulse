import * as React from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn('h-11 w-full rounded-card border border-field bg-surface px-3.5 text-body/[inherit] placeholder:text-ink-faint focus:border-ink focus:ring-[3px] focus:ring-ink/15 disabled:opacity-60 aria-invalid:border-bad', className)}
    {...props}
  />
))
Input.displayName = 'Input'

/**
 * A date field, with the phone's own date picker. The box is drawn by a wrapper, and the input inside has no
 * padding or border of its own: an iPhone sizes a padded date input wider than the space it is given (WebKit
 * bug 301648), which made a form scroll sideways. The wrapper also cuts off anything that still sticks out.
 */
export const DateInput = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>>(({ className, ...props }, ref) => (
  <span className={cn('flex h-11 w-full min-w-0 items-center overflow-hidden rounded-card border border-field bg-surface px-3.5 focus-within:border-ink focus-within:ring-[3px] focus-within:ring-ink/15 has-disabled:opacity-60', className)}>
    <input ref={ref} type="date" className="h-full w-full min-w-0 max-w-full border-0 bg-transparent p-0 text-left text-body/[inherit]" {...props} />
  </span>
))
DateInput.displayName = 'DateInput'

/** A native select (good on phones) styled to match: custom chevron, consistent padding. */
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...props }, ref) => (
  <span className={cn('relative inline-flex', className)}>
    <select ref={ref} className="h-11 w-full appearance-none rounded-card border border-field bg-surface pl-3.5 pr-9 text-body/[inherit] focus:border-ink focus:ring-[3px] focus:ring-ink/15" {...props} />
    <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" aria-hidden />
  </span>
))
Select.displayName = 'Select'

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('mb-1.5 block text-small font-medium text-ink-soft', className)} {...props} />
}

/** A labelled field: the label wraps its control, so screen readers (and tests) tie them together. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="mb-1.5 block text-small font-medium text-ink-soft">{label}</span>
      {children}
      {hint ? <span className="block text-fine leading-relaxed text-ink-faint">{hint}</span> : null}
    </label>
  )
}

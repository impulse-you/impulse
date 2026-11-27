import * as React from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn('h-11 w-full rounded-xl border border-field bg-white px-3.5 text-[15px] placeholder:text-ink-faint focus:border-ink focus:ring-[3px] focus:ring-ink/15 disabled:opacity-60 aria-invalid:border-bad', className)}
    {...props}
  />
))
Input.displayName = 'Input'

/** A native select (good on phones) styled to match: custom chevron, consistent padding. */
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...props }, ref) => (
  <span className={cn('relative inline-flex', className)}>
    <select ref={ref} className="h-11 w-full appearance-none rounded-xl border border-field bg-white pl-3.5 pr-9 text-[15px] focus:border-ink focus:ring-[3px] focus:ring-ink/15" {...props} />
    <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" aria-hidden />
  </span>
))
Select.displayName = 'Select'

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('mb-1.5 block text-sm font-medium text-ink-soft', className)} {...props} />
}

/** A labelled field: the label wraps its control, so screen readers (and tests) tie them together. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="mb-1.5 block text-sm font-medium text-ink-soft">{label}</span>
      {children}
      {hint ? <span className="block text-xs leading-relaxed text-ink-faint">{hint}</span> : null}
    </label>
  )
}

// The country picker for phone numbers: a shadcn-style combobox (Radix
// Popover + cmdk) with flag, name and dial code, searchable by any of them.
import { useMemo, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Command } from 'cmdk'
import { Check, ChevronDown, Search } from 'lucide-react'
import { getCountries, getCountryCallingCode, type CountryCode } from 'libphonenumber-js'
import { cn } from '@/lib/utils'

const names = new Intl.DisplayNames(['en'], { type: 'region' })
const flag = (c: string) => String.fromCodePoint(...[...c.toUpperCase()].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65))

export function CountryPicker({ value, onChange }: { value: CountryCode; onChange: (c: CountryCode) => void }) {
  const [open, setOpen] = useState(false)
  const countries = useMemo(
    () => getCountries().map((code) => ({ code, name: names.of(code) ?? code, dial: getCountryCallingCode(code) })).sort((a, b) => a.name.localeCompare(b.name)),
    [],
  )
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={`Country: ${names.of(value) ?? value}, +${getCountryCallingCode(value)}`}
        className="flex h-11 w-[7.5rem] shrink-0 items-center gap-2 rounded-card border border-field bg-surface pl-3 pr-2.5 text-body/[inherit] hover:border-ink/60 data-[state=open]:border-ink/40"
      >
        <span className="text-body leading-none" aria-hidden>{flag(value)}</span>
        <span className="tabular-nums">+{getCountryCallingCode(value)}</span>
        <ChevronDown className="ml-auto size-4 text-ink-faint" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-50 w-72 overflow-hidden rounded-card border border-line bg-surface elevation-floating">
          <Command
            label="Countries"
            filter={(itemValue, search) => {
              const v = itemValue.toLowerCase()
              const q = search.toLowerCase().replace(/^\+/, '').trim()
              if (!q) return 1
              if (v.startsWith(q) || v.split(' ').includes(q)) return 1
              return v.includes(q) ? 0.5 : 0
            }}
          >
            <div className="flex items-center gap-2 border-b border-line px-3">
              <Search className="size-4 text-ink-faint" aria-hidden />
              <Command.Input autoFocus placeholder="Search country or code" aria-label="Search country or code" className="h-11 w-full bg-transparent text-small placeholder:text-ink-faint" />
            </div>
            <Command.List className="max-h-72 overflow-y-auto p-1">
              <Command.Empty className="px-3 py-6 text-center text-small text-ink-soft">No country found.</Command.Empty>
              {countries.map((c) => (
                <Command.Item
                  key={c.code}
                  value={`${c.name} ${c.code} ${c.dial}`}
                  onSelect={() => {
                    onChange(c.code)
                    setOpen(false)
                  }}
                  className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-small px-2.5 py-2 text-small data-[selected=true]:bg-mist"
                >
                  <span className="text-body leading-none" aria-hidden>{flag(c.code)}</span>
                  <span className="flex-1 truncate">{c.name}</span>
                  <span className="tabular-nums text-ink-soft">+{c.dial}</span>
                  <Check className={cn('size-4', c.code === value ? 'opacity-100' : 'opacity-0')} aria-hidden />
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

import * as React from 'react'
import * as SwitchP from '@radix-ui/react-switch'
import * as ProgressP from '@radix-ui/react-progress'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { cn } from '@/lib/utils'

export function Switch(props: React.ComponentProps<typeof SwitchP.Root>) {
  return (
    <SwitchP.Root {...props} className={cn('relative h-6 w-10 rounded-full bg-line transition-colors data-[state=checked]:bg-ink disabled:opacity-50', props.className)}>
      <SwitchP.Thumb className="block size-5 translate-x-0.5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-[18px]" />
    </SwitchP.Root>
  )
}

export function Progress({ value }: { value: number }) {
  return (
    <ProgressP.Root value={value} className="h-2 w-full overflow-hidden rounded-full bg-mist">
      <ProgressP.Indicator className="h-full bg-ink transition-transform" style={{ transform: `translateX(-${100 - value}%)` }} />
    </ProgressP.Root>
  )
}

export const MenuRoot = Menu.Root
export const MenuTrigger = Menu.Trigger
export function MenuContent({ children }: { children: React.ReactNode }) {
  return (
    <Menu.Portal>
      <Menu.Content align="end" sideOffset={8} className="z-50 min-w-48 rounded-xl border border-line bg-white p-1 shadow-lg">
        {children}
      </Menu.Content>
    </Menu.Portal>
  )
}
export function MenuItem({ className, ...props }: React.ComponentProps<typeof Menu.Item>) {
  return <Menu.Item {...props} className={cn('flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-mist', className)} />
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cn('inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent', className)} aria-label="Loading" />
}

export function ErrorText({ children }: { children?: React.ReactNode }) {
  return children ? <p role="alert" className="text-sm text-bad">{children}</p> : null
}

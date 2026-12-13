import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'
import { RADIUS, TYPE } from '../../../shared/tokens.ts'

// The design system's own sizes (shared/tokens.ts) are named for the merge, so `text-small` is known as a size and
// survives beside a colour (`text-[var(--chat-ink)]`), and `rounded-card` replaces `rounded-surface` as `rounded-lg`
// would replace `rounded-md`. Unknown to it, a class it took for a colour was dropped beside the real colour.
const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: Object.keys(TYPE), radius: Object.keys(RADIUS), ease: ['standard', 'enter', 'exit'] },
    // A level of elevation is a shadow: shadow-none after it takes it away, as it would shadow-md.
    classGroups: { shadow: [{ elevation: ['flat', 'floating', 'overlay'] }] },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

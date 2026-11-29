import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { attempt } from '@/components/ui/toast'

/** Copies a number or an address, and says so. */
export function CopyButton({ value, what }: { value: string; what: string }) {
  const [done, setDone] = useState(false)
  return (
    <Button
      size="icon"
      variant="ghost"
      className="size-10"
      aria-label={`Copy ${what}`}
      onClick={() =>
        void attempt(async () => {
          await navigator.clipboard.writeText(value)
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        }, `${what[0]!.toUpperCase()}${what.slice(1)} copied`)
      }
    >
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}
    </Button>
  )
}

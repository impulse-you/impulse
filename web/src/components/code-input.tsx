// The six-digit code field, shared by sign-in and the code check before a data download. The phone offers the
// code it just received above the keyboard (autocomplete "one-time-code": an iPhone reads it from WhatsApp or
// Messages), only digits are kept, and the code is sent by itself once all six are there.
import { Input } from '@/components/ui/input'

export function CodeInput({ value, onChange, onComplete, disabled, errorId, label = '6-digit code' }: { value: string; onChange: (v: string) => void; onComplete: (v: string) => void; disabled?: boolean; errorId?: string; label?: string }) {
  return (
    <Input
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="123456"
      className="h-14 text-center text-heading tracking-[0.5em]"
      value={value}
      autoFocus
      disabled={disabled}
      aria-label={label}
      aria-invalid={!!errorId}
      aria-describedby={errorId}
      onChange={(e) => {
        const v = e.target.value.replace(/\D/g, '').slice(0, 6)
        onChange(v)
        if (v.length === 6) onComplete(v)
      }}
    />
  )
}

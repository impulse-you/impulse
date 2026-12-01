// The forms that put things in the vault: a login (with an optional
// authenticator), a card (no CVV: that is asked at each purchase), personal
// info. Used on the Vault page and on the secure links the agent sends.
import { useState } from 'react'
import { Lock, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DateInput, Field, Input } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { reason } from '@/components/ui/toast'

export type Kind = 'login' | 'card' | 'personal'
export interface Saved {
  label: string
  sites: string[]
  fields: Record<string, string>
}

export function VaultForm({ kind, site, onSave, submitLabel = 'Save' }: { kind: Kind; site?: string; onSave: (v: Saved) => Promise<void>; submitLabel?: string }) {
  const [f, setF] = useState<Record<string, string>>({ label: site ?? '', sites: site ?? '' })
  const [totp, setTotp] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const bind = (k: string) => ({ value: f[k] ?? '', onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) })
  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      const { label = '', sites = '', ...fields } = f
      await onSave({ label, sites: sites.split(/[\s,]+/).filter(Boolean), fields })
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="space-y-4"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {kind === 'login' ? (
        <>
          <Field label="Site name"><Input {...bind('label')} placeholder="Blinkit" required /></Field>
          <Field label="Used on" hint="Websites this login works on, separated by commas."><Input {...bind('sites')} placeholder="blinkit.com" /></Field>
          <Field label="Username, email or phone"><Input {...bind('username')} autoComplete="off" /></Field>
          <Field label="Password"><Input type="password" {...bind('password')} autoComplete="new-password" /></Field>
          {totp ? (
            <Field label="Authenticator setup key" hint="The key (or otpauth:// link) shown when you set up two-factor sign-in."><Input {...bind('totp_secret')} placeholder="JBSW Y3DP EHPK 3PXP" /></Field>
          ) : (
            <button type="button" className="-mx-2 flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm text-ink-soft hover:text-ink" onClick={() => setTotp(true)}>
              <Plus className="size-4" aria-hidden /> Add authenticator
            </button>
          )}
        </>
      ) : kind === 'card' ? (
        <>
          <Field label="Name" hint="So you can tell your cards apart, e.g. Amex or HDFC."><Input {...bind('label')} placeholder="My Visa" /></Field>
          <Field label="Card number"><Input inputMode="numeric" autoComplete="cc-number" {...bind('number')} placeholder="1234 5678 9012 3456" required /></Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Month"><Input inputMode="numeric" autoComplete="cc-exp-month" maxLength={2} {...bind('exp_month')} placeholder="MM" required /></Field>
            <Field label="Year"><Input inputMode="numeric" autoComplete="cc-exp-year" maxLength={4} {...bind('exp_year')} placeholder="YYYY" required /></Field>
            <Field label="Billing ZIP"><Input autoComplete="postal-code" {...bind('zip')} /></Field>
          </div>
          <Field label="Name on card"><Input autoComplete="cc-name" {...bind('name')} /></Field>
          <p className="text-xs text-ink-faint">Your security code (CVV) is never stored. Impulse asks for it each time you approve a purchase.</p>
        </>
      ) : (
        <>
          <Field label="Label"><Input {...bind('label')} placeholder="Home" required /></Field>
          <Field label="Full name"><Input autoComplete="name" {...bind('name')} /></Field>
          <Field label="Date of birth"><DateInput autoComplete="bday" {...bind('date_of_birth')} /></Field>
          <Field label="Address"><Input autoComplete="address-line1" {...bind('address_line1')} /></Field>
          <Input autoComplete="address-line2" {...bind('address_line2')} placeholder="Apartment, landmark (optional)" aria-label="Address, second line (optional)" />
          <div className="grid grid-cols-2 gap-3">
            <Field label="City"><Input autoComplete="address-level2" {...bind('city')} /></Field>
            <Field label="State"><Input autoComplete="address-level1" {...bind('state')} /></Field>
            <Field label="Postal code"><Input autoComplete="postal-code" {...bind('postal_code')} /></Field>
            <Field label="Country"><Input autoComplete="country-name" {...bind('country')} /></Field>
          </div>
          <Field label="Phone"><Input type="tel" autoComplete="tel" {...bind('phone')} /></Field>
        </>
      )}
      <ErrorText>{error}</ErrorText>
      <Button type="submit" size="lg" className="w-full" aria-busy={busy}>
        {busy ? <Spinner /> : <Lock aria-hidden />} {submitLabel}
      </Button>
      <p className="text-center text-xs text-ink-faint">Encrypted in your vault. Impulse uses it for you without ever seeing it.</p>
    </form>
  )
}

// The forms that put things in the vault: a login, a card, an address, a phone number, the details of someone the
// person books for, a traveller's profile, health insurance. Used on the Vault page and on the secure links the agent sends.
//
// Each form shows only what most people fill in. Anything else (an authenticator, the websites a login is for,
// an address, a passport) waits behind an "Add" row, as Instinct's vault does: the owner found the long forms
// overwhelming (2026-12-07).
import { useState } from 'react'
import { Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DateInput, Input, Select } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { reason } from '@/components/ui/toast'

/** What a form adds. An address and a phone number are personal info, one item each; `personal` is someone else's details. */
export type Kind = 'login' | 'card' | 'personal' | 'address' | 'phone' | 'travel' | 'insurance'
/** The vault section each kind is saved in. */
export const SECTION_OF: Record<Kind, 'login' | 'card' | 'personal' | 'travel' | 'insurance'> = { login: 'login', card: 'card', personal: 'personal', address: 'personal', phone: 'personal', travel: 'travel', insurance: 'insurance' }
export interface Saved {
  label: string
  sites: string[]
  fields: Record<string, string>
}

/** What must be filled before Save can be pressed. */
const NEEDED: Record<Kind, string[]> = {
  login: ['label', 'password'],
  card: ['number', 'exp_month', 'exp_year'],
  personal: ['label', 'name'],
  address: ['label', 'address_line1'],
  phone: ['label', 'phone'],
  travel: ['label'],
  insurance: ['label', 'provider'],
}

/** A labelled field. A secret one carries a lock, as in Instinct's vault. */
function Field({ label, hint, secret, children }: { label: string; hint?: string; secret?: boolean; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-center gap-1.5 text-sm text-ink-soft">
        {secret ? <Lock className="size-3.5" aria-hidden /> : null}
        {label}
      </span>
      {children}
      {hint ? <span className="mt-1.5 block text-xs leading-relaxed text-ink-faint">{hint}</span> : null}
    </label>
  )
}

/** A part of the form that most people skip. It opens with Add, and Remove closes it and clears what was typed. */
function Extra({ label, open, onOpen, onRemove, children }: { label: string; open: boolean; onOpen: () => void; onRemove: () => void; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <div className="flex min-h-10 items-center justify-between gap-3">
        <span className="text-sm text-ink-soft">{label}</span>
        <button type="button" className="-mr-2 min-h-10 rounded-lg px-2 text-sm underline underline-offset-4 hover:text-ink" aria-label={`${open ? 'Remove' : 'Add'} ${label.toLowerCase()}`} onClick={open ? onRemove : onOpen}>
          {open ? 'Remove' : 'Add'}
        </button>
      </div>
      {open ? children : null}
    </div>
  )
}

/** Several lines in the look of a single field: loyalty numbers, one a line. */
function Lines(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={3} className="block w-full resize-y rounded-xl border border-field bg-surface px-3.5 py-2.5 text-[15px] leading-snug placeholder:text-ink-faint focus:border-ink focus:ring-[3px] focus:ring-ink/15" {...props} />
}

export function VaultForm({ kind, site, who, onSave, onCancel, submitLabel = 'Save' }: { kind: Kind; site?: string; who?: string; onSave: (v: Saved) => Promise<void>; onCancel?: () => void; submitLabel?: string }) {
  // Nothing is typed for the person except what the request already named: the site of a login, or who a profile
  // is for when Impulse sent the link for someone else ("Mum"). The owner did not want "Me" typed in (2026-12-07).
  const [f, setF] = useState<Record<string, string>>({ label: site ?? who ?? '', sites: site ?? '' })
  // The parts behind an Add row that are open. A login sent for one site shows that site.
  const [open, setOpen] = useState<Set<string>>(new Set(site ? ['sites'] : []))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const bind = (k: string) => ({ value: f[k] ?? '', onChange: (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value })) })
  /** An Add row over the fields `keys`: removing it forgets what was typed in them. */
  const extra = (id: string, keys: string[]) => ({
    open: open.has(id),
    onOpen: () => setOpen((s) => new Set(s).add(id)),
    onRemove: () => {
      setOpen((s) => {
        const next = new Set(s)
        next.delete(id)
        return next
      })
      setF((v) => Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k))))
    },
  })
  const ready = NEEDED[kind].every((k) => (f[k] ?? '').trim() !== '')
  const addressFields = (
    <>
      <Field label="Address"><Input autoComplete="address-line1" {...bind('address_line1')} /></Field>
      <Input autoComplete="address-line2" {...bind('address_line2')} placeholder="Apartment, landmark (optional)" aria-label="Address, second line (optional)" />
      <div className="grid grid-cols-2 gap-3">
        <Field label="City"><Input autoComplete="address-level2" {...bind('city')} /></Field>
        <Field label="Postal code"><Input autoComplete="postal-code" {...bind('postal_code')} /></Field>
        <Field label="State or region"><Input autoComplete="address-level1" {...bind('state')} /></Field>
        <Field label="Country"><Input autoComplete="country-name" {...bind('country')} /></Field>
      </div>
    </>
  )
  const submit = async () => {
    if (busy || !ready) return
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
          <Field label="Name"><Input {...bind('label')} placeholder='e.g. "Gmail", "GitHub"' /></Field>
          <Field label="Username"><Input {...bind('username')} autoComplete="off" /></Field>
          <Field label="Password" secret><Input type="password" {...bind('password')} autoComplete="new-password" /></Field>
          <Extra label="Authenticator" {...extra('totp', ['totp_secret'])}>
            <Field label="Authenticator setup key" secret hint="Paste the setup key from the website's security settings. Impulse uses it to make sign-in codes.">
              <Input {...bind('totp_secret')} autoComplete="off" />
            </Field>
          </Extra>
          <Extra label="Website" {...extra('sites', ['sites'])}>
            <Input {...bind('sites')} placeholder="Add a website, e.g. amazon.com" aria-label="Website" />
            <p className="text-xs leading-relaxed text-ink-faint">Subdomains included. Without one, Impulse can use this login on any website.</p>
          </Extra>
        </>
      ) : kind === 'card' ? (
        <>
          <Field label="Name"><Input {...bind('label')} placeholder='e.g. "Visa", "Work card"' /></Field>
          <Field label="Card number" secret>
            <Input inputMode="numeric" autoComplete="cc-number" {...bind('number')} placeholder="1234 5678 9012 3456" />
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Month"><Input inputMode="numeric" autoComplete="cc-exp-month" maxLength={2} {...bind('exp_month')} placeholder="MM" /></Field>
            <Field label="Year"><Input inputMode="numeric" autoComplete="cc-exp-year" maxLength={4} {...bind('exp_year')} placeholder="YYYY" /></Field>
            <Field label="CVV" secret><Input type="password" inputMode="numeric" autoComplete="cc-csc" maxLength={4} {...bind('cvv')} /></Field>
          </div>
          <p className="-mt-2 text-xs leading-relaxed text-ink-faint">The CVV is optional. With it saved, you approve a payment with a yes in chat. Without it, Impulse asks for it each time.</p>
          <Field label="Name on card"><Input autoComplete="cc-name" {...bind('name')} /></Field>
          <Extra label="Billing postal code" {...extra('zip', ['zip'])}>
            <Input autoComplete="postal-code" {...bind('zip')} aria-label="Billing postal code" />
          </Extra>
        </>
      ) : kind === 'travel' ? (
        <>
          <Field label="Traveller"><Input {...bind('label')} placeholder='e.g. "Me", "Mum"' /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Seat">
              <Select className="w-full" {...bind('seat')}>
                <option value="">Any</option>
                <option value="window">Window</option>
                <option value="aisle">Aisle</option>
              </Select>
            </Field>
            <Field label="Meal"><Input {...bind('meal')} placeholder="e.g. Vegetarian" /></Field>
          </div>
          <Extra label="Passport" {...extra('passport', ['passport_number', 'passport_country', 'passport_expiry'])}>
            <Field label="Passport number" secret><Input {...bind('passport_number')} autoComplete="off" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Issued by"><Input autoComplete="country-name" {...bind('passport_country')} placeholder="Country" /></Field>
              <Field label="Expires"><DateInput {...bind('passport_expiry')} /></Field>
            </div>
          </Extra>
          <Extra label="Loyalty programmes" {...extra('loyalty', ['loyalty'])}>
            <Field label="Loyalty numbers" secret hint="One a line, the programme and then the number."><Lines {...bind('loyalty')} placeholder="Flying Blue 1234567" autoComplete="off" /></Field>
          </Extra>
          <Extra label="Known traveller number" {...extra('ktn', ['known_traveller_number', 'redress_number'])}>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Known traveller number" secret><Input {...bind('known_traveller_number')} autoComplete="off" /></Field>
              <Field label="Redress number" secret><Input {...bind('redress_number')} autoComplete="off" /></Field>
            </div>
          </Extra>
          <Extra label="Airlines and stays" {...extra('likes', ['airlines', 'hotel_areas'])}>
            <Field label="Airlines you prefer"><Input {...bind('airlines')} placeholder="e.g. Emirates, KLM" /></Field>
            <Field label="Where you like to stay"><Input {...bind('hotel_areas')} placeholder="e.g. Near the old town" /></Field>
          </Extra>
        </>
      ) : kind === 'insurance' ? (
        <>
          <Field label="Who it covers"><Input {...bind('label')} placeholder='e.g. "Me", "Mum"' /></Field>
          <Field label="Insurance company"><Input {...bind('provider')} /></Field>
          <Field label="Plan"><Input {...bind('plan')} /></Field>
          <Field label="Member ID" secret><Input {...bind('member_id')} autoComplete="off" /></Field>
          <Field label="Group number" secret><Input {...bind('group_number')} autoComplete="off" /></Field>
        </>
      ) : kind === 'address' ? (
        <>
          <Field label="Name"><Input {...bind('label')} placeholder='e.g. "Home", "Office"' /></Field>
          {addressFields}
        </>
      ) : kind === 'phone' ? (
        <>
          <Field label="Name"><Input {...bind('label')} placeholder='e.g. "Work mobile"' /></Field>
          <Field label="Phone number"><Input type="tel" autoComplete="tel" {...bind('phone')} /></Field>
        </>
      ) : (
        // Someone else the person books for. Their own name and date of birth come from their account.
        <>
          <Field label="Who it is"><Input {...bind('label')} placeholder='e.g. "Mum"' /></Field>
          <Field label="Full name"><Input autoComplete="off" {...bind('name')} /></Field>
          <Field label="Date of birth"><DateInput autoComplete="off" {...bind('date_of_birth')} /></Field>
          <Extra label="Phone number" {...extra('phone', ['phone'])}>
            <Input type="tel" autoComplete="off" {...bind('phone')} aria-label="Phone number" />
          </Extra>
          <Extra label="Address" {...extra('address', ['address_line1', 'address_line2', 'city', 'state', 'postal_code', 'country'])}>
            {addressFields}
          </Extra>
        </>
      )}
      <ErrorText>{error}</ErrorText>
      {onCancel ? (
        // In a popup, Cancel and Save sit apart at the foot, as in Instinct's vault.
        <div className="-mx-6 flex justify-end gap-2 border-t border-line px-6 pt-4">
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="submit" disabled={!ready} aria-busy={busy}>{busy ? <Spinner /> : null} {submitLabel}</Button>
        </div>
      ) : (
        <Button type="submit" size="lg" className="w-full" disabled={!ready} aria-busy={busy}>
          {busy ? <Spinner /> : <Lock aria-hidden />} {submitLabel}
        </Button>
      )}
    </form>
  )
}

// The forms that put things in the vault: a login, a card, an address, a phone number, the details of someone the
// person books for, health insurance. Used on the Vault page and on the secure links the agent sends.
//
// Each form shows only what most people fill in. Anything else (an authenticator, the websites a login is for,
// an address, a passport) waits behind an "Add" row, as Instinct's vault does: the owner found the long forms
// overwhelming (2026-12-07).
import { useState } from 'react'
import { Eye, EyeOff, Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DateInput, Input } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { reason } from '@/components/ui/toast'

/** What a form adds. An address and a phone number are personal info, one item each; `personal` is someone else's details. */
export type Kind = 'login' | 'card' | 'personal' | 'address' | 'phone' | 'insurance'
/** The vault section each kind is saved in. */
export const SECTION_OF: Record<Kind, 'login' | 'card' | 'personal' | 'insurance'> = { login: 'login', card: 'card', personal: 'personal', address: 'personal', phone: 'personal', insurance: 'insurance' }
export interface Saved {
  label: string
  sites: string[]
  fields: Record<string, string>
}

/** A saved item as its edit form opens (GET /api/vault/:id): everyday details, and which secrets are kept, never their values. */
export interface Editing {
  label: string
  sites: string[]
  fields: Record<string, string>
  kept: string[]
  last4?: string
}

/** Dots in an empty secret field that holds a saved value: typing replaces it, leaving it keeps it. */
const KEPT = '••••••••••'

/**
 * A password typed in, with an eye that shows it while typing, as Instinct's vault has. Only what was typed here can
 * be shown: a saved password is never sent back to the page (vault.forEdit).
 */
function SecretInput(props: React.ComponentProps<typeof Input>) {
  const [shown, setShown] = useState(false)
  const typed = !!String(props.value ?? '')
  return (
    <div className="relative">
      <Input {...props} type={shown && typed ? 'text' : 'password'} className="pr-11" />
      {typed ? (
        <button type="button" className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-ink-soft hover:text-ink" aria-label={shown ? 'Hide what you typed' : 'Show what you typed'} onClick={() => setShown((v) => !v)}>
          {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </button>
      ) : null}
    </div>
  )
}

/** Which form a saved item opens in: the section, and for personal info, what it holds. */
export function kindOf(section: string, fields: Record<string, string>): Kind {
  if (section === 'login' || section === 'agent') return 'login'
  if (section === 'card' || section === 'insurance') return section
  if (fields.address_line1 && !fields.name) return 'address'
  if (fields.phone && !fields.name) return 'phone'
  return 'personal'
}

/** What must be filled before Save can be pressed. */
const NEEDED: Record<Kind, string[]> = {
  login: ['label', 'password'],
  card: ['label', 'number', 'exp_month', 'exp_year'],
  personal: ['label', 'name'],
  address: ['label', 'address_line1'],
  phone: ['label', 'phone'],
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

export function VaultForm({ kind, site, who, editing, onSave, onCancel, onDelete, submitLabel = 'Save' }: { kind: Kind; site?: string; who?: string; editing?: Editing; onSave: (v: Saved) => Promise<void>; onCancel?: () => void; onDelete?: () => void; submitLabel?: string }) {
  // Nothing is typed for the person except what the request already named: the site of a login, or who a profile
  // is for when Impulse sent the link for someone else ("Mum"). The owner did not want "Me" typed in (2026-12-07).
  // An item opened to edit starts from its everyday details; its secrets start empty, showing dots (KEPT).
  const [f, setF] = useState<Record<string, string>>(editing ? { label: editing.label, sites: editing.sites.join(', '), ...editing.fields } : { label: site ?? who ?? '', sites: site ?? '' })
  const kept = new Set(editing?.kept ?? [])
  // The parts behind an Add row that are open. A login sent for one site shows that site, and an item opened to edit
  // shows each part it has.
  const [open, setOpen] = useState<Set<string>>(
    new Set([
      ...(site || editing?.sites.length ? ['sites'] : []),
      ...(kept.has('totp_secret') ? ['totp'] : []),
      ...(editing?.fields.phone ? ['phone'] : []),
      ...(editing?.fields.address_line1 ? ['address'] : []),
    ]),
  )
  /** A secret field's placeholder: dots when one is saved, a card number's last four. */
  const keptHint = (k: string, other?: string) => (kept.has(k) ? (k === 'number' && editing?.last4 ? `•••• •••• •••• ${editing.last4}` : KEPT) : other)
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
  // A secret already saved counts as filled: left empty, it is kept.
  const ready = NEEDED[kind].every((k) => (f[k] ?? '').trim() !== '' || kept.has(k))
  const addressFields = (
    <>
      <Field label="Address line 1"><Input autoComplete="address-line1" {...bind('address_line1')} /></Field>
      <Field label="Address line 2 (optional)"><Input autoComplete="address-line2" {...bind('address_line2')} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="City"><Input autoComplete="address-level2" {...bind('city')} /></Field>
        <Field label="State"><Input autoComplete="address-level1" {...bind('state')} /></Field>
        <Field label="ZIP"><Input autoComplete="postal-code" {...bind('postal_code')} /></Field>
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
          <Field label="Password" secret><SecretInput {...bind('password')} autoComplete="new-password" placeholder={keptHint('password')} /></Field>
          <Extra label="Authenticator" {...extra('totp', ['totp_secret'])}>
            <Field label="Authenticator setup key" secret hint="Paste the setup key from the website's security settings. Impulse uses it to generate sign-in codes.">
              <Input {...bind('totp_secret')} autoComplete="off" placeholder={keptHint('totp_secret')} />
            </Field>
          </Extra>
          <Extra label="Website" {...extra('sites', ['sites'])}>
            <Input {...bind('sites')} placeholder="Add a website, e.g. amazon.com" aria-label="Website" />
            <p className="text-xs leading-relaxed text-ink-faint">Subdomains included. Without one, Impulse can use this login on any website.</p>
          </Extra>
        </>
      ) : kind === 'card' ? (
        <>
          <Field label="Name"><Input {...bind('label')} placeholder='e.g. "Amex", "Visa"' /></Field>
          <Field label="Card number" secret>
            <Input inputMode="numeric" autoComplete="cc-number" {...bind('number')} placeholder={keptHint('number', '1234 5678 9012 3456')} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Expiry month"><Input inputMode="numeric" autoComplete="cc-exp-month" maxLength={2} {...bind('exp_month')} placeholder="MM" /></Field>
            <Field label="Expiry year"><Input inputMode="numeric" autoComplete="cc-exp-year" maxLength={4} {...bind('exp_year')} placeholder="YYYY" /></Field>
          </div>
          <Field label="CVV (optional)" secret><Input type="password" inputMode="numeric" autoComplete="cc-csc" maxLength={4} {...bind('cvv')} placeholder={keptHint('cvv')} /></Field>
          <Field label="Billing ZIP (optional)"><Input autoComplete="postal-code" {...bind('zip')} /></Field>
        </>
      ) : kind === 'insurance' ? (
        <>
          <Field label="Name"><Input {...bind('label')} placeholder='e.g. "Aetna"' /></Field>
          <Field label="Insurance company"><Input {...bind('provider')} /></Field>
          <Field label="Plan"><Input {...bind('plan')} /></Field>
          <Field label="Member ID" secret><Input {...bind('member_id')} autoComplete="off" placeholder={keptHint('member_id')} /></Field>
          <Field label="Group number"><Input {...bind('group_number')} autoComplete="off" /></Field>
        </>
      ) : kind === 'address' ? (
        <>
          <Field label="Name"><Input {...bind('label')} placeholder='e.g. "Home", "Work"' /></Field>
          {addressFields}
        </>
      ) : kind === 'phone' ? (
        <>
          <Field label="Name"><Input {...bind('label')} placeholder='e.g. "Mobile"' /></Field>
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
        // An item opened to edit has Delete on the left, as Instinct's.
        <div className="-mx-6 flex justify-end gap-2 border-t border-line px-6 pt-4">
          {onDelete ? <Button type="button" variant="danger" className="mr-auto" onClick={onDelete}>Delete</Button> : null}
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

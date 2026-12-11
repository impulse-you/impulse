// The forms that put things in the vault, as data: a login, a card, an address, a phone number, the details of
// someone the person books for, health insurance. The web client draws them in web/src/components/vault-forms.tsx
// and the Android app in mobile/src/app/vault-item.tsx. Which kind an item is, which section it is saved in, and
// what must be filled before Save are rules both read from here. The labels are written in the web's form too,
// and a test (tests/vaultforms.test.ts) holds the two equal.
//
// Each form shows only what most people fill in. Anything else (an authenticator, the websites a login is for, an
// address, a phone number) waits behind an "Add" row, as Instinct's vault does.

/** What a form adds. An address and a phone number are personal info, one item each; `personal` is someone else's details. */
export type Kind = 'login' | 'card' | 'personal' | 'address' | 'phone' | 'insurance'
/** The vault section each kind is saved in. */
export const SECTION_OF: Record<Kind, 'login' | 'card' | 'personal' | 'insurance'> = { login: 'login', card: 'card', personal: 'personal', address: 'personal', phone: 'personal', insurance: 'insurance' }

/** Which form a saved item opens in: the section, and for personal info, what it holds. */
export function kindOf(section: string, fields: Record<string, string>): Kind {
  if (section === 'login' || section === 'agent') return 'login'
  if (section === 'card' || section === 'insurance') return section
  if (fields.address_line1 && !fields.name) return 'address'
  if (fields.phone && !fields.name) return 'phone'
  return 'personal'
}

/** What must be filled before Save can be pressed. */
export const NEEDED: Record<Kind, string[]> = {
  login: ['label', 'password'],
  card: ['label', 'number', 'exp_month', 'exp_year'],
  personal: ['label', 'name'],
  address: ['label', 'address_line1'],
  phone: ['label', 'phone'],
  insurance: ['label', 'provider'],
}

/** What each form is called when it adds something. */
export const ADD_TITLE: Record<Kind, string> = { login: 'Add login', card: 'Add card', address: 'Add address', phone: 'Add phone', personal: 'Add details', insurance: 'Add health insurance' }

/** The three sections of the vault, and the kinds of saved item each holds. */
export const VAULT_SECTIONS = [
  { id: 'login', title: 'Logins', empty: 'No logins saved', holds: ['login', 'agent'], add: 'Add a login' },
  { id: 'card', title: 'Cards', empty: 'No cards saved', holds: ['card'], add: 'Add a card' },
  { id: 'personal', title: 'Personal info', empty: 'No personal info saved', holds: ['personal', 'insurance'], add: 'Add personal info' },
] as const

/** What the + under Personal info can add. */
export const PERSONAL_KINDS: Array<{ kind: Kind; title: string }> = [
  { kind: 'address', title: 'Address' },
  { kind: 'phone', title: 'Phone' },
  { kind: 'insurance', title: 'Health insurance' },
]

export interface FormField {
  /** The name the vault keeps it under. `label` is the item's own name, `sites` the websites a login is for. */
  key: string
  label: string
  /** Never shown again once saved, only typed over. */
  secret?: boolean
  placeholder?: string
  hint?: string
  input?: 'numeric' | 'tel' | 'date'
  max?: number
}
/** Fields behind an "Add" row: shown when opened, forgotten when removed. */
export interface FormExtra { id: string; label: string; fields: FormField[] }
export interface VaultFormShape { fields: FormField[]; extras?: FormExtra[] }

const ADDRESS: FormField[] = [
  { key: 'address_line1', label: 'Address line 1' },
  { key: 'address_line2', label: 'Address line 2 (optional)' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'postal_code', label: 'ZIP' },
  { key: 'country', label: 'Country' },
]

export const FORMS: Record<Kind, VaultFormShape> = {
  login: {
    fields: [
      { key: 'label', label: 'Name', placeholder: 'e.g. "Gmail", "GitHub"' },
      { key: 'username', label: 'Username' },
      { key: 'password', label: 'Password', secret: true },
    ],
    extras: [
      { id: 'totp', label: 'Authenticator', fields: [{ key: 'totp_secret', label: 'Authenticator setup key', secret: true, hint: "Paste the setup key from the website's security settings. Impulse uses it to generate sign-in codes." }] },
      { id: 'sites', label: 'Website', fields: [{ key: 'sites', label: 'Website', placeholder: 'Add a website, e.g. amazon.com' }] },
    ],
  },
  card: {
    fields: [
      { key: 'label', label: 'Name', placeholder: 'e.g. "Amex", "Visa"' },
      { key: 'number', label: 'Card number', secret: true, placeholder: '1234 5678 9012 3456', input: 'numeric' },
      { key: 'exp_month', label: 'Expiry month', placeholder: 'MM', input: 'numeric', max: 2 },
      { key: 'exp_year', label: 'Expiry year', placeholder: 'YYYY', input: 'numeric', max: 4 },
      { key: 'cvv', label: 'CVV (optional)', secret: true, input: 'numeric', max: 4 },
      { key: 'zip', label: 'Billing ZIP (optional)' },
    ],
  },
  insurance: {
    fields: [
      { key: 'label', label: 'Name', placeholder: 'e.g. "Aetna"' },
      { key: 'provider', label: 'Insurance company' },
      { key: 'plan', label: 'Plan' },
      { key: 'member_id', label: 'Member ID', secret: true },
      { key: 'group_number', label: 'Group number' },
    ],
  },
  address: { fields: [{ key: 'label', label: 'Name', placeholder: 'e.g. "Home", "Work"' }, ...ADDRESS] },
  phone: { fields: [{ key: 'label', label: 'Name', placeholder: 'e.g. "Mobile"' }, { key: 'phone', label: 'Phone number', input: 'tel' }] },
  personal: {
    fields: [
      { key: 'label', label: 'Who it is', placeholder: 'e.g. "Mum"' },
      { key: 'name', label: 'Full name' },
      { key: 'date_of_birth', label: 'Date of birth', input: 'date' },
    ],
    extras: [
      { id: 'phone', label: 'Phone number', fields: [{ key: 'phone', label: 'Phone number', input: 'tel' }] },
      { id: 'address', label: 'Address', fields: ADDRESS },
    ],
  },
}

/** A saved item as its edit form opens (GET /api/vault/:id): everyday details, and which secrets are kept, never their values. */
export interface Editing { label: string; sites: string[]; fields: Record<string, string>; kept: string[]; last4?: string }

/** Dots in an empty secret field that holds a saved value: typing replaces it, leaving it keeps it. */
export const KEPT = '••••••••••'

/** A secret field's placeholder: dots when one is saved (a card number shows its last four), else the form's own. */
export function keptHint(key: string, editing: Editing | undefined, other?: string): string | undefined {
  if (!editing?.kept.includes(key)) return other
  return key === 'number' && editing.last4 ? `•••• •••• •••• ${editing.last4}` : KEPT
}

/** Whether Save can be pressed: everything needed is typed, or is a secret already saved. */
export const readyToSave = (kind: Kind, typed: Record<string, string>, editing?: Editing): boolean => NEEDED[kind].every((k) => (typed[k] ?? '').trim() !== '' || !!editing?.kept.includes(k))

/** The Add rows that start open: the parts an item being edited already has. */
export function openExtras(editing: Editing | undefined): string[] {
  if (!editing) return []
  return [...(editing.sites.length ? ['sites'] : []), ...(editing.kept.includes('totp_secret') ? ['totp'] : []), ...(editing.fields.phone ? ['phone'] : []), ...(editing.fields.address_line1 ? ['address'] : [])]
}

/** What the form sends: the item's name, its websites as a list, and every other field as typed. */
export function toSave(typed: Record<string, string>): { label: string; sites: string[]; fields: Record<string, string> } {
  const { label = '', sites = '', ...fields } = typed
  return { label, sites: sites.split(/[\s,]+/).filter(Boolean), fields }
}

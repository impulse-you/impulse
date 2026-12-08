// The vault (R5, R6.1): five sections. Logins, Cards, Personal info and
// Health insurance are added by the person (workspace or secure link); Agent
// items are accounts the agent made for them. Values are sealed per item and only ever leave
// the vault to be typed into a page by the server, never into a prompt or a
// log. A card's security code (CVV) is kept only when the person saves it, as
// Instinct's vault does (the owner's decision of 2026-12-07, knowing PCI DSS
// says not to keep it). Otherwise it is given at each purchase and held for
// that checkout only.
import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, eq, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { cvvHolders, vaultItems } from '../db/schema.ts'
import { REPLICA } from '../replica.ts'
import { seal, unseal } from './kms.ts'
import { totp } from './totp.ts'
import { siteMatches } from '../safety/monitor.ts'

export type Section = 'login' | 'card' | 'personal' | 'insurance' | 'agent'
/** The sections a person fills in themselves, on the Vault page or through a secure link. */
export const ADDED_BY_PERSON = ['login', 'card', 'personal', 'insurance'] as const

export interface VaultEntry {
  id: string
  section: Section
  label: string
  hint: string | null
  sites: string[]
  fields: string[]
  createdAt: Date
}

/** Values never shown again once saved, only typed over (forEdit): what would let someone sign in, pay or be impersonated. */
export const SECRETS = new Set(['password', 'totp_secret', 'number', 'cvv', 'id_number', 'member_id'])

const FIELDS: Record<Section, string[]> = {
  login: ['username', 'password', 'totp_secret'],
  card: ['name', 'number', 'exp_month', 'exp_year', 'zip', 'cvv'],
  personal: ['name', 'date_of_birth', 'address_line1', 'address_line2', 'city', 'state', 'postal_code', 'country', 'phone', 'email', 'id_number', 'notes'],
  // Health insurance, one item per person covered, for booking a doctor in their network.
  insurance: ['provider', 'plan', 'member_id', 'group_number', 'holder', 'insurer_phone'],
  agent: ['username', 'password', 'totp_secret', 'notes'],
}

/**
 * Preferences, not secrets: a task must read them to choose (a window seat on a seat map, the vegetarian meal in a
 * dropdown, an insurer's network on a clinic's site), and a value filled from the vault is hidden in every page the
 * task reads, which would hide the word "window" all over a seat map. So these are kept in the item's hint, which
 * a task and the Vault page both show. The numbers beside them are only ever filled.
 */
const SHOWN: Partial<Record<Section, string[]>> = {
  insurance: ['provider', 'plan'],
}

/** A card's security code: 3 digits, or 4 on an Amex. */
const CVV = /^\d{3,4}$/


export class VaultError extends Error {}

function luhn(n: string): boolean {
  let sum = 0
  for (let i = 0; i < n.length; i++) {
    let d = Number(n[n.length - 1 - i])
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2
    sum += d
  }
  return sum % 10 === 0
}

export function cardBrand(n: string): string {
  if (/^4/.test(n)) return 'Visa'
  if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard'
  if (/^3[47]/.test(n)) return 'Amex'
  if (/^(60|65|81|82|508)/.test(n)) return 'RuPay'
  if (/^6/.test(n)) return 'Discover'
  return 'Card'
}

function hintFor(section: Section, f: Record<string, string>, sites: string[]): string | null {
  if (section === 'card') return `•••• ${f.number!.slice(-4)}`
  if (section === 'login' || section === 'agent') return [f.username, sites[0]].filter(Boolean).join(' · ') || null
  // An address says where it is, and a phone number item shows the number, so each is told apart at a glance.
  if (section === 'personal') return [f.city, f.country].filter(Boolean).join(', ') || f.phone || null
  if (section === 'insurance') return [f.provider, f.plan].filter(Boolean).join(' · ').slice(0, 300) || null
  return null
}


/** Checks and normalises what the person entered. */
export function clean(section: Section, input: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of FIELDS[section]) {
    const v = input[k]
    if (v !== undefined && v !== null && String(v).trim() !== '') out[k] = String(v).trim()
  }
  if (section === 'card') {
    const number = (out.number ?? '').replace(/\D/g, '')
    if (number.length < 12 || number.length > 19 || !luhn(number)) throw new VaultError('That card number does not look right.')
    out.number = number
    const m = Number(out.exp_month)
    let y = Number(out.exp_year)
    if (y < 100) y += 2000
    if (!(m >= 1 && m <= 12) || !(y >= 2000)) throw new VaultError('Check the expiry date.')
    const lastDay = new Date(Date.UTC(y, m, 0, 23, 59))
    if (lastDay < new Date()) throw new VaultError('That card has expired.')
    out.exp_month = String(m).padStart(2, '0')
    out.exp_year = String(y)
    if (out.cvv !== undefined && !CVV.test(out.cvv)) throw new VaultError('The security code is the 3 or 4 digits on the card.')
  }
  if ((section === 'login' || section === 'agent') && !out.password && !out.username) throw new VaultError('Enter a username or password.')
  if (section === 'insurance' && !Object.keys(out).length) throw new VaultError('Fill in at least one detail.')
  if (out.totp_secret) totp(out.totp_secret) // throws on a bad setup key
  return out
}

const aad = (userId: string, id: string) => `vault:${userId}:${id}`
const mine = (userId: string, id: string) => and(eq(vaultItems.id, id), eq(vaultItems.userId, userId))
const ENTRY = { id: vaultItems.id, section: vaultItems.section, label: vaultItems.label, hint: vaultItems.hint, sites: vaultItems.sites, filled: vaultItems.filled, createdAt: vaultItems.createdAt }
const entry = (r: { id: string; section: string; label: string; hint: string | null; sites: string[] | null; filled: string[] | null; createdAt: Date }): VaultEntry => ({
  id: r.id,
  label: r.label,
  hint: r.hint,
  createdAt: r.createdAt,
  section: r.section as Section,
  sites: r.sites ?? [],
  // The fields that hold a value. Older items without the list show every field, except a security code, which
  // is only ever there when the list says so.
  fields: r.filled?.length ? r.filled : FIELDS[r.section as Section].filter((f) => f !== 'cvv'),
})

export const vault = {
  async add(userId: string, section: Section, label: string, input: Record<string, unknown>, sites: string[] = []): Promise<VaultEntry> {
    const fields = clean(section, input)
    const id = randomUUID()
    const cleanSites = sites.map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean)
    const name = label.trim() || (section === 'card' ? cardBrand(fields.number!) : cleanSites[0] ?? 'Item')
    await orm().insert(vaultItems).values({ id, userId, section, label: name, hint: hintFor(section, fields, cleanSites), sites: cleanSites, filled: Object.keys(fields), sealed: Buffer.from(await seal(fields, aad(userId, id))) })
    return (await vault.get(userId, id))!
  },

  async list(userId: string): Promise<VaultEntry[]> {
    const rows = await orm().select(ENTRY).from(vaultItems).where(eq(vaultItems.userId, userId)).orderBy(asc(vaultItems.section), asc(vaultItems.createdAt))
    return rows.map(entry)
  },

  async get(userId: string, id: string): Promise<VaultEntry | undefined> {
    const [r] = await orm().select(ENTRY).from(vaultItems).where(mine(userId, id))
    return r ? entry(r) : undefined
  },

  async remove(userId: string, id: string) {
    await orm().delete(vaultItems).where(mine(userId, id))
  },

  /**
   * An item as its edit form shows it (owner, 2026-12-08, as Instinct's vault): its everyday details, and only the
   * names of the secrets it keeps, never their values. A card says its last four, as its row does.
   */
  async forEdit(userId: string, id: string): Promise<{ section: Section; label: string; sites: string[]; fields: Record<string, string>; kept: string[]; last4?: string } | undefined> {
    const [row] = await orm().select({ sealed: vaultItems.sealed, section: vaultItems.section, sites: vaultItems.sites, label: vaultItems.label }).from(vaultItems).where(mine(userId, id))
    if (!row) return undefined
    const f = await unseal<Record<string, string>>(row.sealed, aad(userId, id))
    const section = row.section as Section
    const fields = Object.fromEntries(Object.entries(f).filter(([k]) => !SECRETS.has(k)))
    const kept = FIELDS[section].filter((k) => SECRETS.has(k) && f[k])
    return { section, label: row.label, sites: row.sites ?? [], fields, kept, ...(f.number ? { last4: f.number.slice(-4) } : {}) }
  },

  /**
   * Saves an edited item. Everyday details are taken as given (one left empty is cleared). A secret left empty keeps
   * the one saved, since the form never had it, and one typed replaces it. A card's security code belongs to its card:
   * a new number drops the saved code unless a new one comes with it. Checked whole, as a new item is.
   */
  async edit(userId: string, id: string, label: string, input: Record<string, unknown>, sites?: string[]): Promise<VaultEntry> {
    const [row] = await orm().select({ sealed: vaultItems.sealed, section: vaultItems.section, sites: vaultItems.sites, label: vaultItems.label }).from(vaultItems).where(mine(userId, id))
    if (!row) throw new VaultError('No such vault item.')
    const section = row.section as Section
    const had = await unseal<Record<string, string>>(row.sealed, aad(userId, id))
    const typed = (k: string) => String(input[k] ?? '').trim()
    const merged: Record<string, unknown> = {}
    for (const k of FIELDS[section]) merged[k] = SECRETS.has(k) ? typed(k) || had[k] : input[k]
    if (section === 'card' && typed('number') && typed('number').replace(/\D/g, '') !== had.number && !typed('cvv')) delete merged.cvv
    const fields = clean(section, merged)
    const cleanSites = sites ? sites.map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean) : row.sites ?? []
    const name = label.trim() || row.label
    await orm().update(vaultItems).set({ label: name, sites: cleanSites, hint: hintFor(section, fields, cleanSites), filled: Object.keys(fields), sealed: Buffer.from(await seal(fields, aad(userId, id))) }).where(mine(userId, id))
    return (await vault.get(userId, id))!
  },

  /** A field's value, for the server to type into a page. 'totp' gives the current code; 'cvv' the one held for this checkout. */
  async reveal(userId: string, id: string, field: string, pageUrl?: string): Promise<string> {
    const [row] = await orm().select({ sealed: vaultItems.sealed, section: vaultItems.section, sites: vaultItems.sites, label: vaultItems.label }).from(vaultItems).where(mine(userId, id))
    if (!row) throw new VaultError('No such vault item.')
    // A login goes only into its own sites: a look-alike page gets nothing (R15).
    if (pageUrl && (row.section === 'login' || row.section === 'agent') && !siteMatches(pageUrl, row.sites ?? [])) {
      throw new VaultError(`Not filling: this login is for ${(row.sites ?? []).join(', ')}, but the page is ${new URL(pageUrl).hostname}. It may be a fake sign-in page.`)
    }
    const f = await unseal<Record<string, string>>(row.sealed, aad(userId, id))
    // The code given at this purchase comes first, then one they saved with the card.
    if (field === 'cvv') {
      const cvv = heldCvv(userId, id) ?? (row.section === 'card' ? f.cvv : undefined)
      if (!cvv) throw new VaultError('No CVV for this purchase: the person gives it on the purchase confirmation link.')
      return cvv
    }
    if (field === 'totp') {
      if (!f.totp_secret) throw new VaultError('No authenticator saved for this login.')
      return totp(f.totp_secret)
    }
    if (field === 'exp') return `${f.exp_month}/${f.exp_year?.slice(-2)}`
    if (field === 'exp_year_2') return f.exp_year?.slice(-2) ?? ''
    const v = f[field]
    if (v === undefined) throw new VaultError(`This item has no ${field}.`)
    return v
  },

  /** A vault card's name, its last four digits and whether its security code is saved, for the approval to name it. */
  async cardInfo(userId: string, id: string): Promise<{ label: string; last4: string; cvv: boolean } | undefined> {
    const [r] = await orm().select({ section: vaultItems.section, label: vaultItems.label, hint: vaultItems.hint, filled: vaultItems.filled }).from(vaultItems).where(mine(userId, id))
    if (r?.section !== 'card') return undefined
    return { label: r.label, last4: (r.hint ?? '').replace(/\D/g, '').slice(-4), cvv: !!r.filled?.includes('cvv') }
  },

  async hasSavedCvv(userId: string, id: string): Promise<boolean> {
    return !!(await vault.cardInfo(userId, id))?.cvv
  },

  /** The vault cards with a saved security code that end in these four digits. */
  async cvvCardsEnding(userId: string, last4: string): Promise<string[]> {
    const rows = await orm().select({ id: vaultItems.id, hint: vaultItems.hint, filled: vaultItems.filled }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.section, 'card')))
    return rows.filter((r) => r.filled?.includes('cvv') && (r.hint ?? '').replace(/\D/g, '').slice(-4) === last4).map((r) => r.id)
  },

  /** Adds or replaces fields of an item (an authenticator key the agent enrolled, a seat preference they gave). */
  async setFields(userId: string, id: string, extra: Record<string, string>) {
    const [row] = await orm().select({ sealed: vaultItems.sealed, section: vaultItems.section, sites: vaultItems.sites }).from(vaultItems).where(mine(userId, id))
    if (!row) throw new VaultError('No such vault item.')
    const had = await unseal<Record<string, string>>(row.sealed, aad(userId, id))
    const fields = { ...had, ...extra }
    if (fields.totp_secret) totp(fields.totp_secret)
    await orm().update(vaultItems).set({ filled: Object.keys(fields), hint: hintFor(row.section as Section, fields, row.sites ?? []), sealed: Buffer.from(await seal(fields, aad(userId, id))) }).where(mine(userId, id))
  },

  /**
   * Saves details into a person's profile of one section (Mum's insurance): into the item of
   * that label when there is one, otherwise a new one. Returns the item's id, or undefined when nothing was given.
   */
  async saveProfile(userId: string, section: 'insurance' | 'personal', label: string, input: Record<string, unknown>): Promise<string | undefined> {
    const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== ''))
    if (!Object.keys(given).length) return undefined
    const fields = clean(section, given)
    const name = label.trim() || 'Me'
    const [row] = await orm().select({ id: vaultItems.id }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.section, section), sql`lower(${vaultItems.label}) = lower(${name})`)).orderBy(asc(vaultItems.createdAt)).limit(1)
    if (!row) return (await vault.add(userId, section, name, fields)).id
    await vault.setFields(userId, row.id, fields)
    return row.id
  },

  /** A strong password for an account the agent creates; saved as an Agent item. */
  async newAgentLogin(userId: string, label: string, site: string, username: string): Promise<{ id: string; password: string }> {
    const password = randomBytes(18).toString('base64url').slice(0, 20) + 'a1!'
    const e = await vault.add(userId, 'agent', label, { username, password }, [site])
    return { id: e.id, password }
  },
}


// ---- CVVs: memory only, one checkout, 30 minutes --------------------------
//
// A card's security code is never stored: it lives in the memory of the copy of the app that received it,
// until the checkout it was given for. With several copies running, the task that pays must therefore run on
// that same copy. So the database is told which copy holds a code for which person and card, and until when
// (never the code), and tasks for that person are left for that copy to pick up (see jobs.claim). If that copy
// is gone, the code is gone with it, and the person is asked for it again.

const cvvs = new Map<string, { cvv: string; until: number }>()

export async function holdCvv(userId: string, cardId: string, cvv: string, ttlMs = 30 * 60_000) {
  if (!/^\d{3,4}$/.test(cvv)) throw new VaultError('Enter the 3 or 4 digit security code.')
  cvvs.set(`${userId}:${cardId}`, { cvv, until: Date.now() + ttlMs })
  const row = { replica: REPLICA, until: new Date(Date.now() + ttlMs) }
  await orm().insert(cvvHolders).values({ userId, cardId, ...row }).onConflictDoUpdate({ target: [cvvHolders.userId, cvvHolders.cardId], set: row })
}

function heldCvv(userId: string, cardId: string): string | undefined {
  const k = `${userId}:${cardId}`
  const h = cvvs.get(k)
  if (!h || h.until < Date.now()) {
    cvvs.delete(k)
    return undefined
  }
  return h.cvv
}

export function dropCvv(userId: string, cardId: string) {
  cvvs.delete(`${userId}:${cardId}`)
  void orm().delete(cvvHolders).where(and(eq(cvvHolders.userId, userId), eq(cvvHolders.cardId, cardId))).catch(() => {})
}

/** What a task sees: names, hints and ids, never values. */
export async function describeVault(userId: string): Promise<string> {
  const items = await vault.list(userId)
  if (!items.length) return '(empty: request a secure link from the person when a login or card is needed)'
  // A profile's preferences are in its hint and are read there, so only the fields that are filled are listed.
  return items.map((i) => `- ${i.id}: [${i.section}] ${i.label}${i.hint ? ` (${i.hint})` : ''}${i.sites.length ? ` for ${i.sites.join(', ')}` : ''}; fields: ${i.fields.filter((f) => !SHOWN[i.section]?.includes(f) && f !== 'cvv').join(', ') || '(none to fill)'}${i.section === 'card' ? `, ${i.fields.includes('cvv') ? 'cvv (saved)' : 'cvv (only after purchase confirmation)'}, exp` : ''}${i.section === 'login' || i.section === 'agent' ? ', totp' : ''}`).join('\n')
}

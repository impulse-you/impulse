// The vault (R5, R6.1): six sections. Logins, Cards, Personal info, Travel and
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

export type Section = 'login' | 'card' | 'personal' | 'travel' | 'insurance' | 'agent'
/** The sections a person fills in themselves, on the Vault page or through a secure link. */
export const ADDED_BY_PERSON = ['login', 'card', 'personal', 'travel', 'insurance'] as const

export interface VaultEntry {
  id: string
  section: Section
  label: string
  hint: string | null
  sites: string[]
  fields: string[]
  createdAt: Date
}

const FIELDS: Record<Section, string[]> = {
  login: ['username', 'password', 'totp_secret'],
  card: ['name', 'number', 'exp_month', 'exp_year', 'zip', 'cvv'],
  personal: ['name', 'date_of_birth', 'address_line1', 'address_line2', 'city', 'state', 'postal_code', 'country', 'phone', 'email', 'id_number', 'notes'],
  // A traveller's profile, one item per traveller ("Me", "Mum"). Loyalty numbers are kept one field per programme
  // ("loyalty:Flying Blue"), so a task can fill the one a site asks for by its name.
  travel: ['seat', 'meal', 'airlines', 'hotel_areas', 'known_traveller_number', 'redress_number', 'passport_number', 'passport_country', 'passport_expiry'],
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
  travel: ['seat', 'meal', 'airlines', 'hotel_areas'],
  insurance: ['provider', 'plan'],
}

/** A card's security code: 3 digits, or 4 on an Amex. */
const CVV = /^\d{3,4}$/

/** A loyalty number's field: one per programme. */
const LOYALTY = 'loyalty:'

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
  const first = (v: string) => v.charAt(0).toUpperCase() + v.slice(1)
  if (section === 'travel') {
    const programmes = Object.keys(f).filter((k) => k.startsWith(LOYALTY)).map((k) => k.slice(LOYALTY.length))
    // "No preference" is an answer too: kept, so a booking does not ask again.
    const any = (v: string | undefined, what: string) => v && (/^(any|no preference|none|don'?t mind|either)$/i.test(v.trim()) ? `any ${what}` : `${v.replace(new RegExp(`\\s*${what}s?$`, 'i'), '')} ${what}`)
    const parts = [any(f.seat, 'seat'), any(f.meal, 'meal'), f.airlines && `flies ${f.airlines}`, f.hotel_areas && `stays ${f.hotel_areas}`, programmes.length && `member of ${programmes.join(', ')}`]
    return parts.filter(Boolean).map((p) => first(String(p))).join(' · ').slice(0, 300) || null
  }
  if (section === 'insurance') return [f.provider, f.plan].filter(Boolean).join(' · ').slice(0, 300) || null
  return null
}

/**
 * Loyalty numbers as the person wrote them, one a line, the number last ("Flying Blue 1234567"), into one field
 * per programme. Fields already named "loyalty:<programme>" are kept as they are.
 */
function loyaltyFields(input: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(input)) {
    if (!k.startsWith(LOYALTY) || v === undefined || v === null) continue
    const name = programme(k.slice(LOYALTY.length))
    const number = String(v).trim()
    if (name && number) out[LOYALTY + name] = number
  }
  for (const line of String(input.loyalty ?? '').split(/\r?\n/)) {
    const words = line.trim().split(/\s+/).filter(Boolean)
    if (!words.length) continue
    const number = words.pop()!
    const name = programme(words.join(' '))
    if (!name || !/\d/.test(number)) throw new VaultError('Write each loyalty number after its programme, one a line, like Flying Blue 1234567.')
    out[LOYALTY + name] = number
  }
  return out
}

/** A programme's name, as a field name: plain words, without the punctuation people put before the number. */
const programme = (s: string) => s.replace(/[\s:;,.\-–—#]+$/u, '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)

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
  if (section === 'travel') Object.assign(out, loyaltyFields(input))
  if ((section === 'login' || section === 'agent') && !out.password && !out.username) throw new VaultError('Enter a username or password.')
  if ((section === 'travel' || section === 'insurance') && !Object.keys(out).length) throw new VaultError('Fill in at least one detail.')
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
    if (field.startsWith(LOYALTY)) return loyaltyNumber(f, field.slice(LOYALTY.length))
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
   * Saves details into a person's profile of one section (their travel profile, Mum's insurance): into the item of
   * that label when there is one, otherwise a new one. Returns the item's id, or undefined when nothing was given.
   */
  async saveProfile(userId: string, section: 'travel' | 'insurance' | 'personal', label: string, input: Record<string, unknown>): Promise<string | undefined> {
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

/**
 * The loyalty number for a programme, named as the task names it: exactly, or in part ("Flying Returns" for
 * "Air India Flying Returns"), when only one programme matches.
 */
function loyaltyNumber(f: Record<string, string>, asked: string): string {
  const want = programme(asked).toLowerCase()
  const all = Object.keys(f).filter((k) => k.startsWith(LOYALTY))
  const exact = all.find((k) => k.slice(LOYALTY.length).toLowerCase() === want)
  if (exact) return f[exact]!
  const near = want ? all.filter((k) => { const n = k.slice(LOYALTY.length).toLowerCase(); return n.includes(want) || want.includes(n) }) : []
  if (near.length === 1) return f[near[0]!]!
  const names = all.map((k) => k.slice(LOYALTY.length)).join(', ')
  throw new VaultError(near.length ? `More than one programme matches ${asked}: ${names}. Name the one you mean.` : `No loyalty number for ${asked}.${names ? ` Saved programmes are ${names}.` : ''}`)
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

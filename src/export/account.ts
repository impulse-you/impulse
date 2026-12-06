// account.md: who the person is to Impulse, how it is set up, how they reach it, how they signed in and from
// where, the choices they made about their data and when, their invite links, and their vault by name only.
//
// What is never written here: a session's id or token (a sign-in that still works), a vault item's contents or
// even its hint (a username, the last four digits of a card), and anything of the people who joined by their link
// beyond how many there were.
import { and, asc, desc, eq, gt, inArray } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { prefsOf } from '../agent/pace.ts'
import { limitCurrency } from '../money.ts'
import { count, inline, type Clock } from './md.ts'
import type { ChannelUse } from './conversation.ts'

const yes = (b: boolean) => (b ? 'Yes' : 'No')
/** "- **Label:** value", as Instinct writes a field; nothing for a field with no value. */
const field = (label: string, value: unknown): string[] => (value === null || value === undefined || value === '' ? [] : [`- **${label}:** ${inline(value)}`])
/** Channels by Instinct's names for them: iMessage and SMS are one line of texts. */
const LINKED_WORDS: Record<string, string> = { imessage: 'iMessage and text messages', sms: 'iMessage and text messages', whatsapp: 'WhatsApp', telegram: 'Telegram', email: 'Email', app: 'Impulse app' }


const METHOD_WORDS: Record<string, string> = { code: 'Phone code', passkey: 'Passkey' }

const VAULT_WORDS: Record<string, string> = { login: 'Login', card: 'Card', personal: 'Personal details', travel: 'Travel document', insurance: 'Insurance' }

export async function accountMd(u: User, c: Clock, use: Map<string, ChannelUse>, now: Date): Promise<string> {
  const db = orm()
  const [ids, live, signIns, consents, invites, vaulted, passkeys, early] = await Promise.all([
    db.select({ channel: t.identities.channel, externalId: t.identities.externalId, createdAt: t.identities.createdAt }).from(t.identities).where(eq(t.identities.userId, u.id)).orderBy(asc(t.identities.createdAt)),
    db.select({ method: t.sessions.method, createdAt: t.sessions.createdAt, expiresAt: t.sessions.expiresAt, agent: t.sessions.agent, city: t.sessions.city, country: t.sessions.country }).from(t.sessions).where(and(eq(t.sessions.userId, u.id), gt(t.sessions.expiresAt, now))).orderBy(asc(t.sessions.createdAt)),
    db.select({ payload: t.events.payload, createdAt: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'sign_in'))).orderBy(desc(t.events.createdAt)).limit(500),
    db.select({ payload: t.events.payload, createdAt: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'consent'))).orderBy(asc(t.events.createdAt)),
    db.select({ kind: t.invites.kind, used: t.invites.used, capacity: t.invites.capacity, createdAt: t.invites.createdAt }).from(t.invites).where(eq(t.invites.ownerId, u.id)).orderBy(asc(t.invites.createdAt)),
    db.select({ section: t.vaultItems.section, label: t.vaultItems.label, createdAt: t.vaultItems.createdAt }).from(t.vaultItems).where(eq(t.vaultItems.userId, u.id)).orderBy(asc(t.vaultItems.section), asc(t.vaultItems.createdAt)),
    db.select({ createdAt: t.passkeys.createdAt }).from(t.passkeys).where(eq(t.passkeys.userId, u.id)).orderBy(asc(t.passkeys.createdAt)),
    db.select({ feature: t.featureAccess.feature, status: t.featureAccess.status }).from(t.featureAccess).where(eq(t.featureAccess.userId, u.id)),
  ])
  const invitedBy = u.invitedBy ? (await db.select({ name: t.users.name }).from(t.users).where(inArray(t.users.id, [u.invitedBy])))[0]?.name : undefined
  // Laid out as Instinct's account.md: its sections and fields in its order, "- **Label:** value", and
  // "**Name** — value · …" for a list. What Impulse keeps beyond Instinct's fields follows Instinct's own.
  const out: string[] = ['# Your account', '', '## Profile', '']
  out.push(
    ...field('Name', u.name),
    ...field('Phone numbers', u.phone),
    ...field('Timezone', u.timeZone),
    ...field('Country', u.country),
    ...field('Birthday', u.birthDate),
    ...field('Gender', u.gender),
    ...field('Email', u.email),
    ...field('Impulse email address', u.agentEmail),
    ...field('Language', u.language),
    ...field('Joined', c.at(u.createdAt)),
    ...field('Status', u.status === 'waitlist' ? 'On the waitlist' : 'Active'),
    ...field('Invited by', invitedBy),
  )

  const pace = prefsOf(u)
  const cur = u.autopayLimit ? limitCurrency(u) : undefined
  out.push('', '## Settings', '',
    ...field('Opted out of training data', yes(!u.trainingOptIn)),
    ...field('Impulse-to-Impulse messaging', yes(u.connectionsOn)),
    ...field('Passkey required to sign in', 'No'),
    ...field('Passkeys', passkeys.length ? `${count(passkeys.length, 'passkey')}, the first added ${c.at(passkeys[0]!.createdAt)}` : 'None'),
    ...field('Spend without asking', u.autopayLimit ? `Up to ${u.autopayLimit} ${cur ?? ''} per purchase`.trim() : 'Always asks first'),
    ...field('Messages it sends you unasked', { more: 'More often', less: 'Less often', urgent: 'Only what is urgent', normal: 'As usual' }[pace.pace ?? 'normal']),
    ...field('Unasked messages turned off', pace.off?.length ? pace.off.join(', ') : undefined),
    ...field('Always message you on', u.channelChoice ? (LINKED_WORDS[u.channelChoice] ?? u.channelChoice) : 'The app you use most'),
  )
  for (const f of early) out.push(...field(`Early access to ${f.feature}`, f.status === 'enabled' ? 'On' : 'Waiting'))

  out.push('', '## Linked channels', '')
  out.push(`- **Phone sign-in** — ${inline(u.phone)} · linked ${c.at(u.createdAt)}`)
  for (const i of ids) {
    const last = use.get(i.channel)?.lastIn
    // The app's own chat is known by the account's id, which says nothing to a person.
    const who = i.channel === 'app' ? 'this account' : inline(i.externalId)
    out.push(`- **${inline(LINKED_WORDS[i.channel] ?? i.channel)}** — ${who} · linked ${c.at(i.createdAt)}${last ? ` · last message ${c.at(last)}` : ''}`)
  }

  out.push('', '## Sign-ins and devices', '', '### Active sessions', '')
  if (!live.length) out.push('No sign-in is active.')
  for (const s of live) out.push(`- ${METHOD_WORDS[s.method ?? ''] ?? 'Sign-in from before the way was recorded'} — signed in ${c.at(s.createdAt)} · expires ${c.at(s.expiresAt)}`)
  out.push('', '### Network activity', '')
  out.push(`- Signed up — ${u.signupPlace ? inline(u.signupPlace) : 'place not recorded'}`)
  for (const e of [...signIns].reverse()) {
    const p = e.payload as { method?: string; network?: string; agent?: string; country?: string; city?: string }
    const where = [p.city, p.country].filter(Boolean).map(inline).join(', ')
    out.push(`- ${p.method === 'passkey' ? 'Signed in with a passkey' : 'Signed in with a phone code'} — ${c.at(e.createdAt)}${p.network ? ` · IP ${inline(p.network)}` : ''}${where ? ` · ${where}` : ''}${p.agent ? ` · ${inline(p.agent)}` : ''}`)
  }

  out.push('', '## Consents', '')
  const history = (setting: string, words: { on: string; off: string }) => consents
    .filter((e) => (e.payload as { setting?: string }).setting === setting)
    .map((e) => `  - ${c.at(e.createdAt)}: ${(e.payload as { value?: boolean }).value ? words.on : words.off}`)
  out.push(`- **Training data opt-out:** ${yes(!u.trainingOptIn)}`, ...history('trainingOptIn', { on: 'opted in', off: 'opted out' }))
  out.push(`- **Age check:** ${u.birthDate ? `birthday ${inline(u.birthDate)} (minimum age 18)` : 'not done yet'}`)
  out.push(`- **Impulse-to-Impulse messaging opt-out:** ${yes(!u.connectionsOn)}`, ...history('connectionsOn', { on: 'opted in', off: 'opted out' }))

  out.push('', '## Invites', '', '### Invite links', '')
  if (!invites.length) out.push('No invite links yet.')
  for (const i of invites) out.push(`- active · ${i.used} joined${i.kind === 'user' ? '' : ` of ${i.capacity}`} · created ${c.at(i.createdAt)}`)

  // Impulse's addition, after Instinct's sections: the vault by item name only.
  out.push('', '## Vault', '', 'The items you saved, by name only. What is in them stays encrypted and is never put in this export.', '')
  if (!vaulted.length) out.push('Your vault is empty.')
  for (const v of vaulted) out.push(`- **${inline(v.label)}** — ${VAULT_WORDS[v.section] ?? inline(v.section)} · added ${c.at(v.createdAt)}`)
  return out.join('\n') + '\n'
}


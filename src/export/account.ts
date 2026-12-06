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
import { CHANNEL_WORDS, type ChannelUse } from './conversation.ts'

const yes = (b: boolean) => (b ? 'Yes' : 'No')
const field = (label: string, value: unknown) => `- **${label}** · ${inline(value) || 'Not given'}`

const SETTING_WORDS: Record<string, { title: string; on: string; off: string }> = {
  trainingOptIn: { title: 'Help improve Impulse', on: 'turned on', off: 'turned off' },
  connectionsOn: { title: 'Trusted people can reach your Impulse', on: 'turned on', off: 'turned off' },
}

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
  const out: string[] = ['# Your account', '', '## Profile', '']
  out.push(
    field('Name', u.name),
    field('Phone number', u.phone),
    field('Email', u.email),
    field('Impulse email address', u.agentEmail),
    field('Time zone', u.timeZone),
    field('Country', u.country),
    field('Language', u.language),
    field('Birthday', u.birthDate),
    field('Gender', u.gender),
    field('Joined', c.at(u.createdAt)),
    field('Status', u.status === 'waitlist' ? 'On the waitlist' : 'Active'),
  )
  if (invitedBy) out.push(field('Invited by', invitedBy))

  const pace = prefsOf(u)
  const cur = u.autopayLimit ? limitCurrency(u) : undefined
  out.push('', '## Settings', '',
    field('Help improve Impulse', yes(u.trainingOptIn)),
    field('Trusted people can reach your Impulse', yes(u.connectionsOn)),
    field('Spend without asking', u.autopayLimit ? `Up to ${u.autopayLimit} ${cur ?? ''} per purchase`.trim() : 'Always asks first'),
    field('Messages it sends you unasked', { more: 'More often', less: 'Less often', urgent: 'Only what is urgent', normal: 'As usual' }[pace.pace ?? 'normal']),
  )
  if (pace.off?.length) out.push(field('Unasked messages turned off', pace.off.join(', ')))
  out.push(
    field('Always message you on', u.channelChoice ? (CHANNEL_WORDS[u.channelChoice] ?? u.channelChoice) : 'The app you use most'),
    field('Passkeys', passkeys.length ? `${count(passkeys.length, 'passkey')}, the first added ${c.at(passkeys[0]!.createdAt)}` : 'None'),
  )
  for (const f of early) out.push(field(`Early access to ${f.feature}`, f.status === 'enabled' ? 'On' : 'Waiting'))

  out.push('', '## Linked channels', '')
  out.push(`- **Phone sign-in** · ${inline(u.phone)} · linked ${c.at(u.createdAt)}`)
  for (const i of ids) {
    const last = use.get(i.channel)?.lastIn
    // The app's own chat is known by the account's id, which says nothing to a person.
    const who = i.channel === 'app' ? 'Impulse app' : inline(i.externalId)
    out.push(`- **${inline(CHANNEL_WORDS[i.channel] ?? i.channel)}** · ${who} · linked ${c.at(i.createdAt)}${last ? ` · last message ${c.at(last)}` : ''}`)
  }

  out.push('', '## Sign-ins and devices', '', '### Active sessions', '')
  if (!live.length) out.push('No sign-in is active.')
  for (const s of live) {
    const where = [s.city, s.country].filter(Boolean).map(inline).join(', ')
    const how = METHOD_WORDS[s.method ?? '']
    // A sign-in from before the way was kept: said in plain sentences, with its dates.
    if (!how) out.push(`- Signed in ${c.at(s.createdAt)}. How was not recorded then. Expires ${c.at(s.expiresAt)}.`)
    else out.push(`- ${how} · signed in ${c.at(s.createdAt)} · expires ${c.at(s.expiresAt)}${where ? ` · ${where}` : ''}${s.agent ? ` · ${inline(s.agent)}` : ''}`)
  }
  out.push('', '### Network activity', '')
  out.push(`- Signed up · ${u.signupPlace ? inline(u.signupPlace) : 'place not known'} · ${c.at(u.createdAt)}`)
  for (const e of signIns) {
    const p = e.payload as { method?: string; network?: string; agent?: string; country?: string; city?: string }
    const where = [p.city, p.country].filter(Boolean).map(inline).join(', ')
    out.push(`- ${METHOD_WORDS[p.method ?? ''] ?? 'Signed in'} · ${c.at(e.createdAt)}${p.network ? ` · network ${inline(p.network)}` : ''}${where ? ` · ${where}` : ''}${p.agent ? ` · ${inline(p.agent)}` : ''}`)
  }
  if (signIns.length === 500) out.push('- The 500 latest sign-ins are listed.')

  out.push('', '## Consents', '')
  for (const [setting, words] of Object.entries(SETTING_WORDS)) {
    const now = setting === 'trainingOptIn' ? u.trainingOptIn : u.connectionsOn
    out.push(`- **${words.title}** · ${yes(now)}`)
    for (const e of consents) {
      const p = e.payload as { setting?: string; value?: boolean }
      if (p.setting === setting) out.push(`  - ${c.at(e.createdAt)} · ${p.value ? words.on : words.off}`)
    }
  }
  out.push(`- **Age check** · ${u.birthDate ? `birthday ${inline(u.birthDate)}, minimum age 18` : 'not given yet'}`)

  out.push('', '## Invites', '', '### Invite links', '')
  if (!invites.length) out.push('You have no invite links yet.')
  for (const i of invites) out.push(`- ${i.kind === 'user' ? 'Your own link' : 'A shared link'} · ${count(i.used, 'person', 'people')} joined${i.kind === 'user' ? '' : ` of ${i.capacity}`} · created ${c.at(i.createdAt)}`)

  out.push('', '## Vault', '', 'The items you saved, by name only. What is in them stays encrypted and is never put in this export.', '')
  if (!vaulted.length) out.push('Your vault is empty.')
  for (const v of vaulted) out.push(`- **${inline(v.label)}** · ${VAULT_WORDS[v.section] ?? inline(v.section)} · added ${c.at(v.createdAt)}`)
  return out.join('\n') + '\n'
}


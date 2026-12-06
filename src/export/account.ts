// The person's account: account.md for its single facts (who they are to Impulse and how it is set up), and a list
// for each thing they have many of (ways they reach Impulse, sign-ins, privacy choices, invite links, vault items).
//
// What is never written: a session's id or token (a sign-in that still works), a vault item's contents or even its
// hint (a username, the last four digits of a card), and anything of the people who joined by their link beyond how
// many there were.
import { and, asc, desc, eq, gt, inArray } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { prefsOf } from '../agent/pace.ts'
import { appLink } from '../agent/outbox.ts'
import { limitCurrency } from '../money.ts'
import { count, csv, inline, type Clock } from './md.ts'
import type { ChannelUse } from './conversation.ts'

const yes = (b: boolean) => (b ? 'Yes' : 'No')
/** "- **Label** value"; nothing for a field with no value. */
const field = (label: string, value: unknown): string[] => (value === null || value === undefined || value === '' ? [] : [`- **${label}** ${inline(value)}`])
/** Channels by the names people know them by: iMessage and SMS are one line of texts. */
export const LINKED_WORDS: Record<string, string> = { imessage: 'iMessage and text messages', sms: 'iMessage and text messages', whatsapp: 'WhatsApp', telegram: 'Telegram', email: 'Email', app: 'Impulse app' }
const METHOD_WORDS: Record<string, string> = { code: 'Signed in with a phone code', passkey: 'Signed in with a passkey' }
/** What a vault item is, after its name ("Blinkit, a login"). */
const VAULT_ITEM: Record<string, string> = { login: 'a login', card: 'a card', personal: 'personal details', travel: 'a travel document', insurance: 'insurance details' }
const SETTING_WORDS: Record<string, string> = { trainingOptIn: 'Help improve Impulse', connectionsOn: 'Trusted people can reach your Impulse' }

export async function accountFiles(u: User, c: Clock, use: Map<string, ChannelUse>, now: Date): Promise<Array<{ path: string; content: string }>> {
  const db = orm()
  const [ids, live, signIns, consents, invites, vaulted, passkeys, early, pushes] = await Promise.all([
    db.select({ channel: t.identities.channel, externalId: t.identities.externalId, createdAt: t.identities.createdAt }).from(t.identities).where(eq(t.identities.userId, u.id)).orderBy(asc(t.identities.createdAt)),
    db.select({ method: t.sessions.method, createdAt: t.sessions.createdAt, expiresAt: t.sessions.expiresAt, network: t.sessions.network, agent: t.sessions.agent, city: t.sessions.city, country: t.sessions.country }).from(t.sessions).where(and(eq(t.sessions.userId, u.id), gt(t.sessions.expiresAt, now))).orderBy(asc(t.sessions.createdAt)),
    db.select({ payload: t.events.payload, createdAt: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'sign_in'))).orderBy(desc(t.events.createdAt)).limit(500),
    db.select({ payload: t.events.payload, createdAt: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'consent'))).orderBy(asc(t.events.createdAt)),
    db.select({ code: t.invites.code, kind: t.invites.kind, used: t.invites.used, capacity: t.invites.capacity, createdAt: t.invites.createdAt }).from(t.invites).where(eq(t.invites.ownerId, u.id)).orderBy(asc(t.invites.createdAt)),
    db.select({ section: t.vaultItems.section, label: t.vaultItems.label, createdAt: t.vaultItems.createdAt }).from(t.vaultItems).where(eq(t.vaultItems.userId, u.id)).orderBy(asc(t.vaultItems.section), asc(t.vaultItems.createdAt)),
    db.select({ createdAt: t.passkeys.createdAt }).from(t.passkeys).where(eq(t.passkeys.userId, u.id)).orderBy(asc(t.passkeys.createdAt)),
    db.select({ feature: t.featureAccess.feature, status: t.featureAccess.status }).from(t.featureAccess).where(eq(t.featureAccess.userId, u.id)),
    db.select({ at: t.pushSubscriptions.createdAt }).from(t.pushSubscriptions).where(eq(t.pushSubscriptions.userId, u.id)),
  ])
  const invitedBy = u.invitedBy ? (await db.select({ name: t.users.name }).from(t.users).where(inArray(t.users.id, [u.invitedBy])))[0]?.name : undefined

  const pace = prefsOf(u)
  const cur = u.autopayLimit ? limitCurrency(u) : undefined
  const md = ['# Your account', '', '## Profile', '',
    ...field('Name', u.name),
    ...field('Phone number', u.phone),
    ...field('Email', u.email),
    ...field('Impulse email address', u.agentEmail),
    ...field('Time zone', u.timeZone),
    ...field('Country', u.country),
    ...field('Language', u.language),
    ...field('Birthday', u.birthDate),
    ...field('Gender', u.gender),
    ...field('Joined', c.at(u.createdAt)),
    ...field('Where you signed up', u.signupPlace),
    ...field('Status', u.status === 'waitlist' ? 'On the waitlist' : 'Active'),
    ...field('First app you chose to message Impulse on', u.homeChannel ? (LINKED_WORDS[u.homeChannel] ?? u.homeChannel) : undefined),
    ...field('First opened the Impulse app on a phone', u.appInstalledAt ? c.at(u.appInstalledAt) : undefined),
    ...field('Invited by', invitedBy),
    '', '## Settings', '',
    ...field('Help improve Impulse', yes(u.trainingOptIn)),
    ...field('Trusted people can reach your Impulse', yes(u.connectionsOn)),
    ...field('Passkeys', passkeys.length ? `${count(passkeys.length, 'passkey')}, the first added ${c.at(passkeys[0]!.createdAt)}` : 'None'),
    ...field('Spend without asking', u.autopayLimit ? `Up to ${u.autopayLimit} ${cur ?? ''} per purchase`.trim() : 'Always asks first'),
    ...field('Messages it sends you unasked', { more: 'More often', less: 'Less often', urgent: 'Only what is urgent', normal: 'As usual' }[pace.pace ?? 'normal']),
    ...field('Unasked messages turned off', pace.off?.length ? pace.off.join(', ') : undefined),
    ...field('Always message you on', u.channelChoice ? (LINKED_WORDS[u.channelChoice] ?? u.channelChoice) : 'The app you use most'),
    ...field('Age check', u.birthDate ? `Birthday ${u.birthDate}, minimum age 18` : undefined),
    ...field('Notifications from the Impulse app', pushes.length ? `On for ${count(pushes.length, 'device')}` : 'Off'),
    ...early.flatMap((f) => field(`Early access to ${f.feature}`, f.status === 'enabled' ? 'On' : 'Waiting')),
  ]

  // Each way they reach Impulse: the channel and its address together, as a person names one.
  const channels = csv(['Where', 'Linked on', 'Last message from you'], [
    [`Phone sign-in, ${u.phone}`, c.cell(u.createdAt), ''],
    ...ids.map((i) => [`${LINKED_WORDS[i.channel] ?? i.channel}${i.channel === 'app' ? '' : `, ${i.externalId}`}`, c.cell(i.createdAt), c.cell(use.get(i.channel)?.lastIn)]),
  ])
  // Sign-up, every sign-in kept (the latest 500, oldest first), and the sign-ins still active with when they end.
  const where = (o: { city?: string | null; country?: string | null }) => [o.city, o.country].filter(Boolean).join(', ')
  const signins = csv(['When', 'What happened', 'Connected from', 'Place', 'Browser', 'Signed in until'], [
    [c.cell(u.createdAt), 'Signed up', '', u.signupPlace ?? '', '', ''],
    ...[...signIns].reverse().map((e) => {
      const p = e.payload as { method?: string; network?: string; agent?: string; country?: string; city?: string }
      return [c.cell(e.createdAt), METHOD_WORDS[p.method ?? ''] ?? 'Signed in', p.network ?? '', where(p), p.agent ?? '', '']
    }),
    ...live.map((s) => [c.cell(s.createdAt), `Still signed in${s.method ? `, ${s.method === 'passkey' ? 'with a passkey' : 'with a phone code'}` : ''}`, s.network ?? '', where(s), s.agent ?? '', c.cell(s.expiresAt)]),
  ])
  // Where each privacy choice stands now, then every change they made to one, oldest first.
  const choices = csv(['When', 'What you chose'], [
    ['Now', `${SETTING_WORDS.trainingOptIn} is ${u.trainingOptIn ? 'on' : 'off'}`],
    ['Now', `${SETTING_WORDS.connectionsOn} is ${u.connectionsOn ? 'on' : 'off'}`],
    ...consents.map((e) => {
      const p = e.payload as { setting?: string; value?: boolean }
      return [c.cell(e.createdAt), `${p.value ? 'Turned on' : 'Turned off'} ${SETTING_WORDS[p.setting ?? ''] ?? 'a privacy setting'}`]
    }),
  ])
  const inviteRows = csv(['Made on', 'Link', 'People who joined'], invites.map((i) => [c.cell(i.createdAt), `${i.kind === 'user' ? 'Your own link, with no limit' : `A shared link for ${count(i.capacity, 'person', 'people')}`}, at ${appLink(`/invite/${i.code}`)}`, i.kind === 'user' ? String(i.used) : `${i.used} of ${i.capacity}`]))
  const vault = csv(['Item', 'Added on'], vaulted.map((v) => [`${v.label}, ${VAULT_ITEM[v.section] ?? v.section.replace(/_/g, ' ')}`, c.cell(v.createdAt)]))
  return [
    { path: 'account.md', content: md.join('\n') + '\n' },
    { path: 'ways-you-reach-impulse.csv', content: channels },
    { path: 'sign-ins.csv', content: signins },
    { path: 'privacy-choices.csv', content: choices },
    { path: 'invite-links.csv', content: inviteRows },
    { path: 'vault.csv', content: vault },
  ]
}

// The person's account: account.md for who they are to Impulse and how it is set up, written as sentences (their
// profile and settings, the ways they reach Impulse, their links, the items in their vault by name, the accounts
// they connected), and a list for each thing that comes as a long list (every sign-in, every choice they made).
//
// What is never written: a session's id or token (a sign-in that still works), a vault item's contents or even its
// hint (a username, the last four digits of a card), and anything of the people who joined by their link beyond how
// many there were.
import { deviceWords } from './flow.ts'
import { and, asc, eq, gt, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import type { User } from '../db/repo.ts'
import { prefsOf } from '../agent/pace.ts'
import { appLink } from '../agent/outbox.ts'
import { limitCurrency } from '../money.ts'
import { IMPULSE } from '../db/changes.ts'
import { trustedLink } from '../web/hosts.ts'
import { servicesOf, type Service } from '../connect/oauth.ts'
import { catalog } from '../connect/catalog.ts'
import { count, csv, inline, type Clock } from './md.ts'
import { cityAndCountry, countryName, GENDER_WORDS, languageName, permissionWords, placeWords, QUIET_WORDS } from './words.ts'
import type { ChannelUse } from './conversation.ts'

const yes = (b: boolean) => (b ? 'Yes' : 'No')
/** "- **Label** value"; nothing for a field with no value. */
const field = (label: string, value: unknown): string[] => (value === null || value === undefined || value === '' ? [] : [`- **${label}** ${inline(value)}`])
/** A web address of Impulse's own, as written in Markdown: an underscore in it is part of it, never emphasis. */
const address = (url: string) => `<${url.replace(/[<>\s]/g, encodeURIComponent)}>`
/** One sentence as a list entry, its values made safe. */
const said = (s: string) => `- ${inline(s)}`
/** Channels by the names people know them by: iMessage and SMS are one line of texts. */
export const LINKED_WORDS: Record<string, string> = { imessage: 'iMessage and text messages', sms: 'iMessage and text messages', whatsapp: 'WhatsApp', telegram: 'Telegram', email: 'Email', app: 'Impulse app' }
const METHOD_WORDS: Record<string, string> = { code: 'Signed in with a phone code', passkey: 'Signed in with a passkey' }
/** How a sign-in that is still live was made, after "Still signed in". A page the Android app opened is its own kind. */
const LIVE_WORDS: Record<string, string> = { code: ', with a phone code', passkey: ', with a passkey', app: ', on a page opened from the Impulse app' }
/** What a vault item is, after its name ("Blinkit, a login"). */
const VAULT_ITEM: Record<string, string> = { login: 'a login', card: 'a card', personal: 'personal details', insurance: 'insurance details' }
const SETTING_WORDS: Record<string, string> = { trainingOptIn: 'Help improve Impulse', connectionsOn: 'Trusted people can reach your Impulse', phoneContacts: 'Contacts from your phone' }
const SERVICE_WORDS: Record<Service, string> = { mail: 'Gmail', calendar: 'Calendar', tasks: 'Tasks', drive: 'Drive', docs: 'Docs', sheets: 'Sheets', slides: 'Slides', contacts: 'Contacts' }
/** Each connector by the name Settings gives it (connect/catalog.ts), so "github" reads "GitHub". */
const providerName = (id: string) => catalog().find((p) => p.id === id)?.name ?? 'Another service'
const andList = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '')
/** What became of an export they asked for, by how it ended. */
const EXPORT_WORDS: Record<string, string> = { ready: 'it was ready to download', failed: 'it could not be made', preparing: 'it was being prepared' }
/** Sign-ins are read a page at a time, so a person with years of them is never read into memory at once. */
const PAGE = 2000

export async function accountFiles(u: User, c: Clock, use: Map<string, ChannelUse>, now: Date): Promise<Array<{ path: string; content: string }>> {
  const db = orm()
  const [ids, live, consents, invites, links, vaulted, passkeys, early, pushes, accounts, groups, chats, asked] = await Promise.all([
    db.select({ channel: t.identities.channel, externalId: t.identities.externalId, createdAt: t.identities.createdAt }).from(t.identities).where(eq(t.identities.userId, u.id)).orderBy(asc(t.identities.createdAt)),
    db.select({ method: t.sessions.method, createdAt: t.sessions.createdAt, expiresAt: t.sessions.expiresAt, network: t.sessions.network, agent: t.sessions.agent, city: t.sessions.city, country: t.sessions.country }).from(t.sessions).where(and(eq(t.sessions.userId, u.id), gt(t.sessions.expiresAt, now))).orderBy(asc(t.sessions.createdAt)),
    db.select({ payload: t.events.payload, createdAt: t.events.createdAt }).from(t.events).where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'consent'))).orderBy(asc(t.events.createdAt)),
    db.select({ code: t.invites.code, kind: t.invites.kind, used: t.invites.used, capacity: t.invites.capacity, createdAt: t.invites.createdAt }).from(t.invites).where(eq(t.invites.ownerId, u.id)).orderBy(asc(t.invites.createdAt)),
    db.select({ token: t.connectLinks.token, createdAt: t.connectLinks.createdAt }).from(t.connectLinks).where(and(eq(t.connectLinks.userId, u.id), isNull(t.connectLinks.revokedAt))),
    db.select({ section: t.vaultItems.section, label: t.vaultItems.label, createdAt: t.vaultItems.createdAt }).from(t.vaultItems).where(eq(t.vaultItems.userId, u.id)).orderBy(asc(t.vaultItems.section), asc(t.vaultItems.createdAt)),
    db.select({ createdAt: t.passkeys.createdAt }).from(t.passkeys).where(eq(t.passkeys.userId, u.id)).orderBy(asc(t.passkeys.createdAt)),
    db.select({ feature: t.featureAccess.feature, status: t.featureAccess.status }).from(t.featureAccess).where(eq(t.featureAccess.userId, u.id)),
    // Every device with notifications on: a browser's subscription, or a phone with the Android app.
    Promise.all([
      db.select({ at: t.pushSubscriptions.createdAt }).from(t.pushSubscriptions).where(eq(t.pushSubscriptions.userId, u.id)),
      db.select({ at: t.pushDevices.createdAt }).from(t.pushDevices).where(eq(t.pushDevices.userId, u.id)),
    ]).then(([browsers, phones]) => [...browsers, ...phones]),
    db.select({ provider: t.connectors.provider, account: t.connectors.account, scopes: t.connectors.scopes, createdAt: t.connectors.createdAt, brokenAt: t.connectors.brokenAt }).from(t.connectors).where(eq(t.connectors.userId, u.id)).orderBy(asc(t.connectors.createdAt)),
    db.select({ id: t.groups.id, name: t.groups.name, channel: t.groups.channel, trusted: t.groupMembers.trusted, declined: t.groupMembers.declined, joinedAt: t.groupMembers.joinedAt })
      .from(t.groupMembers).innerJoin(t.groups, eq(t.groups.id, t.groupMembers.groupId)).where(eq(t.groupMembers.userId, u.id)).orderBy(asc(t.groupMembers.joinedAt)),
    db.select().from(t.chatState).where(and(eq(t.chatState.userId, u.id), or(isNotNull(t.chatState.pinnedAt), eq(t.chatState.muted, true), eq(t.chatState.archived, true), eq(t.chatState.markedUnread, true)))),
    db.select({ createdAt: t.dataExports.createdAt, status: t.dataExports.status, downloadedAt: t.dataExports.downloadedAt, downloadAgent: t.dataExports.downloadAgent, downloadPlace: t.dataExports.downloadPlace }).from(t.dataExports).where(eq(t.dataExports.userId, u.id)).orderBy(asc(t.dataExports.createdAt)),
  ])
  const invitedBy = u.invitedBy ? (await db.select({ name: t.users.name }).from(t.users).where(inArray(t.users.id, [u.invitedBy])))[0]?.name : undefined
  const groupName = (g: { name: string | null; channel: string }) => g.name ?? `a group chat on ${LINKED_WORDS[g.channel] ?? 'another app'}`

  const pace = prefsOf(u)
  const cur = u.autopayLimit ? limitCurrency(u) : undefined
  const md = ['# Your account', '', '## Profile', '',
    ...field('Name', u.name),
    ...field('Phone number', u.phone),
    ...field('Email', u.email),
    ...field('Impulse email address', u.agentEmail),
    ...field('Time zone', u.timeZone),
    ...field('Country', countryName(u.country)),
    ...field('Language', languageName(u.language)),
    ...field('Birthday', u.birthDate),
    ...field('Gender', u.gender ? (GENDER_WORDS[u.gender] ?? 'As you described it') : undefined),
    ...field('Joined', c.at(u.createdAt)),
    ...field('Where you signed up', placeWords(u.signupPlace)),
    ...field('Status', u.status === 'waitlist' ? 'On the waitlist' : 'Using Impulse'),
    ...field('First app you chose to message Impulse on', u.homeChannel ? (LINKED_WORDS[u.homeChannel] ?? 'Another app') : undefined),
    ...field('First opened the Impulse app on a phone', u.appInstalledAt ? c.at(u.appInstalledAt) : undefined),
    ...field('Last opened the Impulse app', u.appSeenAt ? c.at(u.appSeenAt) : undefined),
    ...field('Invited by', invitedBy),
    '', '## Settings', '',
    ...field('Help improve Impulse', yes(u.trainingOptIn)),
    ...field('Trusted people can reach your Impulse', yes(u.connectionsOn)),
    ...field('Passkeys', passkeys.length ? `${count(passkeys.length, 'passkey')}, the first added ${c.at(passkeys[0]!.createdAt)}` : 'None'),
    ...field('Spend without asking', u.autopayLimit ? `Up to ${u.autopayLimit} ${cur ?? ''} per purchase`.trim() : 'Always asks first'),
    ...field('Messages it sends you unasked', { more: 'More often', less: 'Less often', urgent: 'Only what is urgent', normal: 'As usual' }[pace.pace ?? 'normal']),
    ...field('Unasked messages turned off', pace.off?.length ? pace.off.map((o) => QUIET_WORDS[o] ?? 'one kind').join(', ') : undefined),
    ...field('Always message you on', u.channelChoice ? (LINKED_WORDS[u.channelChoice] ?? 'Another app') : 'The app you use most'),
    ...field('Age check', u.birthDate ? `Birthday ${u.birthDate}, minimum age 18` : undefined),
    ...field('Notifications from the Impulse app', pushes.length ? `On for ${count(pushes.length, 'device')}` : 'Off'),
    ...early.flatMap((f) => field(`Early access to ${f.feature.replace(/[_-]+/g, ' ')}`, f.status === 'enabled' ? 'On' : 'Waiting')),
  ]

  // Each way they reach Impulse: the app and its address together, when it was linked and when they last wrote there.
  md.push('', '## Ways you reach Impulse', '', said(`You sign in with your phone number ${u.phone}, since ${c.at(u.createdAt)}.`))
  for (const i of ids) {
    const where = LINKED_WORDS[i.channel] ?? 'Another app'
    const last = use.get(i.channel)?.lastIn
    md.push(said(`${where}${i.channel === 'app' ? '' : `, as ${i.externalId}`}, linked on ${c.at(i.createdAt)}.${last ? ` Your last message there was on ${c.at(last)}.` : ''}`))
  }

  // Their links: the one that invites people to Impulse (and any shared one), and the one that asks to connect.
  md.push('', '## Your links', '')
  for (const i of invites) {
    const what = i.kind === 'user' ? 'Your own invite link, with no limit' : `A shared invite link for ${count(i.capacity, 'person', 'people')}`
    const joined = i.kind === 'user' ? count(i.used, 'person', 'people') : `${i.used} of ${i.capacity}`
    md.push(`- ${inline(what)}, at ${address(appLink(`/invite/${encodeURIComponent(i.code)}`))}. ${inline(`Made on ${c.at(i.createdAt)}. ${cap(joined)} joined with it.`)}`)
  }
  for (const l of links) md.push(`- Your link for people to connect with you as trusted people, at ${address(trustedLink(encodeURIComponent(l.token)))}. ${inline(`Made on ${c.at(l.createdAt)}.`)}`)
  if (!invites.length && !links.length) md.push('You have no links yet.')

  // The vault by name only: what each item is and when it was added, never what is in it.
  md.push('', '## Your vault', '')
  for (const v of vaulted) md.push(said(`${v.label}, ${VAULT_ITEM[v.section] ?? 'an item'}, added on ${c.at(v.createdAt)}.`))
  if (!vaulted.length) md.push('Your vault is empty.')

  // Each connected account: what Impulse may use in it, each permission it granted in words, and whether it works.
  md.push('', '## Connected accounts', '')
  for (const a of accounts) {
    const parts = andList(servicesOf(a.provider, a.scopes ?? []).map((s) => SERVICE_WORDS[s]))
    // Each permission in words, and those with no words of their own counted, never shown as their codes.
    const known = [...new Set((a.scopes ?? []).map(permissionWords).filter((w): w is string => !!w))]
    const others = (a.scopes ?? []).filter((x) => !permissionWords(x)).length
    const granted = [...known.map((g) => g.charAt(0).toLowerCase() + g.slice(1)), ...(others ? [`use ${count(others, 'more permission', 'more permissions')}`] : [])]
    md.push(said([
      `${[providerName(a.provider), a.account].filter(Boolean).join(', ')}, connected on ${c.at(a.createdAt)}.`,
      parts ? `Impulse may use ${parts}.` : '',
      granted.length ? `It allowed Impulse to ${andList(granted)}.` : '',
      a.brokenAt ? `It stopped working on ${c.at(a.brokenAt)} and needs connecting again.` : 'It works.',
    ].filter(Boolean).join(' ')))
  }
  if (!accounts.length) md.push('You have not connected an account yet.')

  // Sign-up, every sign-in kept (oldest first, a page at a time), and the sign-ins still active with when they end.
  const rows: unknown[][] = [[c.cell(u.createdAt), 'Signed up', '', placeWords(u.signupPlace), '', '']]
  let after: { at: Date; id: string } | undefined
  for (;;) {
    const next = after ? or(gt(t.events.createdAt, after.at), and(eq(t.events.createdAt, after.at), gt(t.events.id, after.id))) : undefined
    const page = await db.select({ id: t.events.id, payload: t.events.payload, createdAt: t.events.createdAt }).from(t.events)
      .where(and(eq(t.events.userId, u.id), eq(t.events.kind, 'sign_in'), next)).orderBy(asc(t.events.createdAt), asc(t.events.id)).limit(PAGE)
    for (const e of page) {
      const p = e.payload as { method?: string; network?: string; agent?: string; country?: string; city?: string }
      rows.push([c.cell(e.createdAt), METHOD_WORDS[p.method ?? ''] ?? 'Signed in', p.network ?? '', cityAndCountry(p), p.agent ?? '', ''])
    }
    if (page.length < PAGE) break
    after = { at: page.at(-1)!.createdAt, id: page.at(-1)!.id }
  }
  for (const s of live) rows.push([c.cell(s.createdAt), `Still signed in${LIVE_WORDS[s.method ?? ''] ?? ''}`, s.network ?? '', cityAndCountry(s), s.agent ?? '', c.cell(s.expiresAt)])
  const signins = csv(['When', 'What happened', 'Connected from', 'Place', 'Browser', 'Signed in until'], rows)

  // Every choice they made: where each privacy setting stands now and each change to it, each group chat they let
  // reach their Impulse or not, how they keep each chat in the app, and each time they asked for their data.
  const threadName = new Map(groups.map((g) => [g.id, groupName(g)]))
  const choices = csv(['When', 'What you chose'], [
    ['Now', `${SETTING_WORDS.trainingOptIn} is ${u.trainingOptIn ? 'on' : 'off'}`],
    ['Now', `${SETTING_WORDS.connectionsOn} is ${u.connectionsOn ? 'on' : 'off'}`],
    ...consents.map((e) => {
      const p = e.payload as { setting?: string; value?: boolean }
      return [c.cell(e.createdAt), `${p.value ? 'Turned on' : 'Turned off'} ${SETTING_WORDS[p.setting ?? ''] ?? 'a privacy setting'}`]
    }),
    ...groups.map((g) => [c.cell(g.joinedAt), `Joined ${groupName(g)}, and ${g.trusted ? 'let it reach your Impulse' : g.declined ? 'said no to it reaching your Impulse' : 'have not said whether it may reach your Impulse'}`]),
    ...chats.flatMap((s) => {
      const chat = s.thread === IMPULSE ? 'your chat with Impulse' : threadName.get(s.thread) ?? 'a group chat you have left'
      return [
        ...(s.pinnedAt ? [[c.cell(s.pinnedAt), `Pinned ${chat} in the app`]] : []),
        ...(s.muted ? [['Now', `${cap(chat)} is muted in the app`]] : []),
        ...(s.archived ? [['Now', `${cap(chat)} is archived in the app`]] : []),
        ...(s.markedUnread ? [['Now', `${cap(chat)} is marked unread in the app`]] : []),
      ]
    }),
    ...asked.map((x) => [c.cell(x.createdAt), `Asked for a copy of your data, and ${EXPORT_WORDS[x.status] ?? 'it was made'}${x.downloadedAt ? `. Downloaded ${c.cell(x.downloadedAt)}${deviceWords(x.downloadAgent) ? ` with ${deviceWords(x.downloadAgent)}` : ''}${x.downloadPlace ? ` from ${x.downloadPlace}` : ''}` : ''}`]),
  ])
  return [
    { path: 'account.md', content: md.join('\n') + '\n' },
    { path: 'sign-ins.csv', content: signins },
    { path: 'your-choices.csv', content: choices },
  ]
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

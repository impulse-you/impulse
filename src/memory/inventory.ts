// "What do you know about me", answered the way Instinct answers it: in honest groups, what they told Impulse, what
// came from each account they connected (with counts), what Impulse inferred or has not confirmed, what it does not
// hold, what trusted people's Impulses can get, and where to manage all of it. The agent's what_i_know tool returns
// this; the agent answers from it in the chat (agent/prompts.ts).
//
// Nothing here reads a sealed value: vault items are listed by kind and name only, never their hint or contents.
import { q } from '../db/pool.ts'
import { memory, type MemoryNote, type User } from '../db/repo.ts'
import { appLink } from '../agent/outbox.ts'
import { contacts, TRUSTED_ACCESS } from '../people/people.ts'
import { PROFILE } from './profile.ts'

/** The note kinds that are what they told Impulse, by how the group calls them. */
const TOLD: Array<{ title: string; kinds: string[] }> = [
  { title: 'What they want to get done', kinds: ['goal'] },
  { title: 'About them', kinds: ['fact', 'preference', 'procedure'] },
  { title: 'People in their life', kinds: ['person'] },
  { title: 'House rules they set', kinds: ['rule'] },
  { title: 'Dated events they told you of', kinds: ['timeline'] },
]
/** Kinds never listed: Impulse's own working notes, and the profile and summary, which are shown on their own. */
const NOT_LISTED = new Set(['howto', 'summary', PROFILE])

/** Where to manage what Impulse knows: the same words as the Settings screens. */
export const MANAGE = {
  memory: 'Settings, What Impulse knows',
  accounts: 'Settings, Connectors',
  imported: 'Settings, Data and privacy, Delete imported data',
  export: '/settings/export',
}

const own = (n: MemoryNote) => !n.source
const told = (n: MemoryNote) => own(n) && n.kind !== 'observation' && (n.basis === 'said' || n.basis === null)
const guessed = (n: MemoryNote) => n.basis === 'inferred' || n.basis === 'unconfirmed' || n.kind === 'pattern'

/** Lines of notes, as many as fit `room` characters, and how many did not. */
function lines(notes: MemoryNote[], room: number, mark = false): { text: string; left: number } {
  const out: string[] = []
  let used = 0
  for (const n of notes) {
    const how = mark ? (n.basis === 'unconfirmed' ? ' (not confirmed)' : ' (inferred)') : ''
    const line = `   - ${n.subject && n.kind === 'person' ? '' : n.subject ? `${n.subject}: ` : ''}${n.text}${how}`
    if (used + line.length + 1 > room) break
    used += line.length + 1
    out.push(line)
  }
  return { text: out.join('\n'), left: notes.length - out.length }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The inventory of what Impulse holds about the person, in the groups the answer uses. `full` lists every note
 * (bounded only to keep the tool's answer readable); otherwise a few of each group, with counts for the rest.
 */
export async function inventory(user: User, o: { full?: boolean } = {}): Promise<string> {
  const room = o.full ? 6000 : 1500
  const notes = (await memory.all(user.id)).filter((n) => !NOT_LISTED.has(n.kind))
  const profile = (await memory.ofKinds(user.id, [PROFILE]))[0]
  const out: string[] = []
  if (profile) out.push(`Your profile of them, to lead with in a sentence or two of your own:\n${profile.text}`)

  // 1. What they told Impulse.
  const said = notes.filter(told)
  const saidGroups = TOLD.map((g) => ({ ...g, notes: said.filter((n) => g.kinds.includes(n.kind)) })).filter((g) => g.notes.length)
  out.push(`1. What they told you (${plural(said.length, 'note')}):${saidGroups.length ? '' : ' nothing yet.'}`)
  for (const g of saidGroups) {
    const l = lines(g.notes, room)
    out.push(`  ${g.title} (${g.notes.length}):\n${l.text}${l.left ? `\n   (and ${l.left} more)` : ''}`)
  }

  // 2. From each connected account, with counts.
  const accounts = await q<{ id: string; provider: string; account: string; broken: boolean }>(`SELECT id, provider, account, broken_at IS NOT NULL AS broken FROM connectors WHERE user_id = $1 ORDER BY provider, created_at`, [user.id])
  out.push(`2. From their connected accounts:${accounts.length ? '' : ' none connected.'}`)
  for (const a of accounts) {
    const name = `${a.provider === 'google' ? 'Google' : a.provider[0]!.toUpperCase() + a.provider.slice(1)}${a.account ? ` (${a.account})` : ''}${a.broken ? ', no longer letting you in until they connect it again' : ''}`
    if (a.provider !== 'google') {
      out.push(`  ${name}: connected. You use it only when they ask, and keep nothing copied from it.`)
      continue
    }
    // Served by google_mail_pkey and google_events_pkey (both lead with the connector).
    const [held] = await q<{ mail: number; events: number }>(`SELECT (SELECT count(*)::int FROM google_mail WHERE connector_id = $1) AS mail, (SELECT count(*)::int FROM google_events WHERE connector_id = $1) AS events`, [a.id])
    const mine = notes.filter((n) => n.source?.startsWith('google:') && n.source.endsWith(`:${a.account}`))
    const bySteps = new Map<string, number>()
    for (const n of mine) {
      const step = n.source!.split(':')[1]!
      bySteps.set(step, (bySteps.get(step) ?? 0) + 1)
    }
    const STEP: Record<string, string> = { mail: 'from a year of receipts, bookings and orders in their mail', sent: 'from who they write to and how', calendar: 'from their calendar', contacts: 'from their contacts', tasks: 'from their Google Tasks', drive: 'from the names of their Drive files' }
    const steps = [...bySteps].map(([s, k]) => `${plural(k, 'note')} ${STEP[s] ?? `from ${s}`}`)
    out.push(`  ${name}: ${steps.length ? steps.join(', ') : 'no notes yet'}. Also held: ${plural(held!.mail, 'recent email', 'recent emails')} (sender, subject, date and at most the opening line, kept 90 days) and ${plural(held!.events, 'calendar event')} (two weeks back to a month ahead).`)
    if (o.full && mine.length) {
      const l = lines(mine.filter((n) => n.kind !== 'observation'), room)
      if (l.text) out.push(`${l.text}${l.left ? `\n   (and ${l.left} more)` : ''}`)
    }
  }
  // What the regular look at their recent mail and calendar noticed (connect/observe.ts), kept without a source.
  const watched = notes.filter((n) => n.kind === 'observation' && !n.source).length
  if (watched) out.push(`  Things noticed in their recent mail and calendar since they connected: ${plural(watched, 'note')}.`)
  const [orders] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE user_id = $1 AND source = 'mail'`, [user.id])
  if (orders!.n) out.push(`  Orders read from their mail, for "my usual": ${orders!.n}.`)

  // 3. What Impulse inferred, or has not confirmed.
  const guesses = notes.filter(guessed)
  const [days] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM days WHERE user_id = $1`, [user.id])
  const g = lines(guesses, room, true)
  out.push(`3. What you inferred or have not confirmed (${plural(guesses.length, 'note')}; say "correct me if wrong" on these):${guesses.length ? `\n${g.text}${g.left ? `\n   (and ${g.left} more)` : ''}` : ' nothing.'}`)
  if (days!.n) out.push(`  You also keep a short diary of their days with you: ${plural(days!.n, 'day')} so far.`)

  // 4. What Impulse does not hold.
  const vault = await q<{ section: string; label: string }>(`SELECT section, label FROM vault_items WHERE user_id = $1 ORDER BY section, label`, [user.id])
  out.push([
    `4. What you do not hold:`,
    `   - Their vault (${plural(vault.length, 'item')}${vault.length ? `: ${vault.map((v) => `${v.label} (${v.section})`).join(', ')}` : ''}) is sealed. You can never read what is in it. A task fills it in on a site without you seeing it.`,
    `   - No card numbers, CVVs or bank codes are kept anywhere you can read. A bank's code is used once, when they give it.`,
    `   - Nothing from apps or accounts they have not connected, and no full email bodies or file contents are kept from those they have.`,
  ].join('\n'))

  // 5. What trusted people's Impulses can get.
  const people = (await contacts(user)).filter((c) => c.status === 'active')
  out.push(people.length
    ? `5. What trusted people's Impulses can get:\n${people.map((c) => `   - ${c.name}: ${c.myGrant ?? 'nothing yet'}`).join('\n')}${people.some((c) => c.myGrant === TRUSTED_ACCESS.text) ? '\n   (That is the standard access every trusted person gets until they change it.)' : ''}`
    : `5. What trusted people's Impulses can get: no one is connected yet. Someone they connect with gets, by default, only while the two of them plan something: ${TRUSTED_ACCESS.text}`)

  // 6. Where to manage it.
  out.push(`6. Where they manage it: ${MANAGE.memory} to see and delete anything you remember. ${MANAGE.accounts} to disconnect an account. ${MANAGE.imported} removes everything read from their accounts. Download my data (${appLink(MANAGE.export)}) gives them the complete copy.`)
  return out.join('\n')
}

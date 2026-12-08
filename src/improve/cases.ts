// "Help improve Impulse": when something goes wrong for someone who leaves it on (a task fails or gives up, a reply
// is given up on, they say what Impulse did was wrong), one short case is kept, so the lessons pass (lessons.ts) can
// learn from many people's cases what to do better. The setting is read afresh at the moment of capture, so turning
// it off stops capture at once.
//
// A case holds no user id and nothing personal. Everything known to be theirs (their name, number and emails, the
// people in their life, their vault's labels and logins, what a task typed from the vault) and everything that looks
// personal is removed first (redact.ts), and a case that still looks personal is not kept. The person is kept only
// as a salted hash, to count distinct people and to erase their cases when they delete their account.
import { createHmac } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { orm, q } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { memory, users } from '../db/repo.ts'
import { looksPersonal, redact } from './redact.ts'

/**
 * The key a person's cases are kept under. The salt is IMPULSE_CASE_SALT, else SESSION_SECRET (which is never rotated
 * without signing everyone out). If it ever changes, cases kept under the old one can no longer be found to erase,
 * and are removed by age (90 days). Without either, nothing is kept.
 */
export function personKey(userId: string): string | undefined {
  const salt = process.env.IMPULSE_CASE_SALT || process.env.SESSION_SECRET
  return salt ? createHmac('sha256', salt).update(`case:${userId}`).digest('hex') : undefined
}

const KINDS: Array<[string, RegExp]> = [
  ['cancel', /\b(cancel|refund|return|unsubscrib)/i],
  ['booking', /\b(book|reserv|ticket|flight|hotel|train|appointment|check-?in)/i],
  ['order', /\b(order|buy|purchas|cart|grocer|deliver|shop)/i],
  ['account', /\b(sign ?up|sign ?in|log ?in|account|password|register)/i],
  ['form', /\b(form|apply|application|fill|submit|renew)/i],
  ['find', /\b(find|search|compare|look ?up|check|price|research)/i],
]

/** What kind of job a task is, read from its title: lessons are grouped by it. */
export function taskKind(text: string): string {
  return KINDS.find(([, re]) => re.test(text))?.[0] ?? 'other'
}

export interface CaseInput {
  kind: 'task_failed' | 'gave_up' | 'correction'
  site?: string | null
  taskKind?: string | null
  asked?: string
  did?: string
  wrong: string
  outcome: string
}

/** Everything known to be this person's own, to be removed from what is kept. */
async function theirs(userId: string, user: { name: string | null; email: string | null; phone: string; agentEmail: string | null }): Promise<string[]> {
  const people = (await memory.ofKinds(userId, ['person'])).flatMap((m) => {
    // "Priya (wife)" names Priya.
    const name = String(m.subject ?? '').replace(/\(.*?\)/g, '').trim()
    return name ? [name, ...name.split(/\s+/)] : []
  })
  const vault = await orm().select({ label: t.vaultItems.label, hint: t.vaultItems.hint }).from(t.vaultItems).where(eq(t.vaultItems.userId, userId))
  const name = user.name ?? ''
  return [name, ...name.split(/\s+/), user.email ?? '', user.agentEmail ?? '', user.phone, user.phone.replace(/^\+\d{2}/, ''), ...people, ...vault.flatMap((v) => [v.label, v.hint ?? ''])]
}

/**
 * Whether the person's Impulse holds anything from their Google account: an account connected now, an observation
 * noticed in their mail or calendar, a note with a Google source left by the read dropped in #304, a note brought over
 * from an Instinct export (Instinct read their Google account, so its notes may hold what it read there), or an
 * order taken from their mail. One indexed read each
 * (connectors_user_provider_account_key, memory_notes_user_id_kind_idx, orders_user_id_ordered_at).
 */
export async function holdsGoogleData(userId: string): Promise<boolean> {
  const [r] = await q<{ yes: boolean }>(`SELECT EXISTS (SELECT 1 FROM connectors WHERE user_id = $1 AND provider = 'google')
      OR EXISTS (SELECT 1 FROM memory_notes WHERE user_id = $1 AND (kind = 'observation' OR source LIKE 'google:%' OR source = 'instinct'))
      OR EXISTS (SELECT 1 FROM orders WHERE user_id = $1 AND source = 'mail') AS yes`, [userId])
  return !!r?.yes
}

/** What a case says went wrong when the words the turn or the task wrote cannot be kept. */
const PLAIN: Record<CaseInput['kind'], string | undefined> = {
  task_failed: 'The task did not finish.',
  gave_up: 'A reply failed on every try and was given up on.',
  // A correction is only what the model wrote from the conversation, so nothing of it is left to keep.
  correction: undefined,
}

/**
 * Keeps one case for `userId`, if they help improve Impulse. `secrets` are values a task typed from their vault.
 * Returns what happened: kept, off (they do not help, or no salt is set), refused (something personal was left) or
 * withheld (it would be only words that may come from their Google data).
 *
 * Google's Limited Use rules let what Impulse reads from Gmail, Calendar, Drive and Contacts personalise this
 * person's own Impulse, never improve it for everyone. What was read is in every turn's context and in what tasks
 * are told, so any words a turn or a task wrote may carry it, and removing names and numbers does not remove a
 * fact. So for someone whose Impulse holds Google data a case keeps only what Impulse's own code wrote: its kind,
 * the site, the kind of task and a fixed sentence. Fewer of their cases teach anything, which is the price.
 */
export async function keepCase(userId: string, c: CaseInput, secrets: Iterable<string> = []): Promise<'kept' | 'off' | 'refused' | 'withheld'> {
  const user = await users.byId(userId)
  const person = personKey(userId)
  if (!user || !user.trainingOptIn || user.status === 'deleted' || !person) return 'off'
  if (await holdsGoogleData(userId)) {
    const plain = PLAIN[c.kind]
    if (!plain) return 'withheld'
    c = { kind: c.kind, site: c.site, taskKind: c.taskKind, outcome: c.outcome, wrong: plain, ...(c.kind === 'task_failed' ? { asked: `${c.taskKind || 'other'} task${c.site ? ` on ${c.site}` : ''}` } : {}) }
  }
  const known = [...(await theirs(userId, user)), ...secrets]
  const parts: Array<[string, string]> = []
  for (const [label, raw, max] of [['Asked:', c.asked, 200], ['Did:', c.did, 300], ['Went wrong:', c.wrong, 300]] as const) {
    const text = raw?.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const clean = redact(text.slice(0, max), known)
    // Each part is checked on its own, before its label goes on.
    const leftover = looksPersonal(clean, known)
    if (leftover) {
      console.warn(`[cases] a ${c.kind} case was not kept: it still held ${leftover}`)
      return 'refused'
    }
    parts.push([label, clean])
  }
  const summary = parts.map(([label, text]) => `${label} ${text}`).join('\n')
  await q(`INSERT INTO learning_cases (id, person, kind, site, task_kind, summary, outcome) VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6)`, [person, c.kind, c.site || null, c.taskKind || null, summary, c.outcome])
  return 'kept'
}

/** Erases a person's cases (account deletion). */
export async function eraseCases(userId: string): Promise<void> {
  const person = personKey(userId)
  if (person) await q(`DELETE FROM learning_cases WHERE person = $1`, [person])
}

/** The person's task touched in the last two hours, which a correction is most likely about, with its site. */
export async function recentTask(userId: string): Promise<{ title: string; site: string | null } | undefined> {
  const [t] = await q<{ title: string; site: string | null }>(`SELECT t.title, o.site FROM tasks t LEFT JOIN task_outcomes o ON o.task_id = t.id
    WHERE t.user_id = $1 AND t.updated_at > now() - interval '2 hours' ORDER BY t.updated_at DESC LIMIT 1`, [userId])
  return t
}

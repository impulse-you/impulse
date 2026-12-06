// What sending an email as the person, or changing many of their emails at once, needs: their yes to exactly
// that, held here in code rather than in a prompt. On Reddit, Instinct sent an email before the person approved
// it. A yes is a question of its own kind, asked with the thing itself in front of them, as a purchase is. It is
// used once, and only for what they were shown: a changed email is a different email and needs a new yes.
import { createHash } from 'node:crypto'
import { questions, tasks, users } from '../db/repo.ts'
import { route, sendToUser, threadOf } from '../agent/outbox.ts'
import type { Origin } from '../agent/policy.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import type { Attachment } from '../gateway/types.ts'

/** Where an ask is made from: the main agent's turn, or a task (which then stops and waits for the answer). */
export interface Where {
  origin: Origin
  channel?: string | null
  userScheduled?: boolean
  taskId?: string | null
  /** The person's message the work is for, so the ask is threaded under it. */
  replyTo?: string | null
  /** Called once the ask has reached them: the turn counts it as something said. */
  sent?: () => void
  /** A task stops here and waits for `what`; it is resumed with their answer. */
  wait?: (what: string) => Promise<void>
}

/**
 * Sends the person `text`, which asks for a yes, and records the question it asks, so a 👍 on that message or
 * their yes in words answers it. Returns the question's id, or why it could not be asked.
 */
export async function askYes(userId: string, a: { text: string; kind: string; summary: string; meta: Record<string, unknown>; attachments?: Attachment[] }, at: Where): Promise<{ id: string } | { blocked: string }> {
  const user = await users.byId(userId)
  if (!user) return { blocked: 'no such person' }
  // A picture asked about goes with the ask itself, so the yes is to the picture they saw.
  const r = await sendToUser(user, { kind: 'text', text: a.text, ...(a.attachments?.length ? { attachments: a.attachments } : {}), ...(at.replyTo ? { replyTo: at.replyTo } : {}) }, { origin: at.origin, ...(at.channel ? { channel: at.channel } : {}), ...(at.taskId ? { taskId: at.taskId } : {}), ...(at.userScheduled ? { userScheduled: true } : {}) })
  // Not seen is not asked: a yes can only answer something they were shown.
  if (!r.sent) return { blocked: r.blocked && !r.blocked.ok ? r.blocked.reason : 'no channel' }
  at.sent?.()
  const id = await route(user, r.channel)
  const qid = await questions.add({ userId, taskId: at.taskId ?? null, messageId: r.messageId ?? '', threadKey: id ? threadOf(id) : '', text: a.summary, kind: a.kind, meta: a.meta })
  if (at.taskId) await tasks.note(at.taskId, `[paused] waiting for their yes to ${a.summary}`)
  await at.wait?.(`their yes to ${a.summary}`)
  return { id: qid }
}

/**
 * The person's yes of this kind, if they gave it and it is still unused, and when `withinMs` is given, if it was
 * given that recently. Nothing is used up here.
 */
export async function yesFor(userId: string, id: string, kind: string, what: string, withinMs?: number): Promise<{ id: string; meta: Record<string, any> } | { refused: string }> {
  const q = id ? await questions.byId(id) : undefined
  if (!q || q.userId !== userId || q.kind !== kind) return { refused: `there is no approval with that id for ${what}. Show it to them first` }
  if (q.answer === false) return { refused: `they said no to ${what}` }
  if (q.answer !== true) return { refused: `they have not said yes to ${what} yet` }
  const meta = (q.meta ?? {}) as Record<string, any>
  if (meta.used) return { refused: 'that yes was already used, once. Doing it again needs a new yes' }
  if (withinMs !== undefined && Date.now() - (q.answeredAt ?? q.createdAt).getTime() > withinMs) return { refused: `that yes is more than ${Math.round(withinMs / 60_000)} minutes old. Show it to them again for a new one` }
  return { id: q.id, meta }
}

// ---- A file to a contact, and a page with their own photo -------------------------------------------------------
// Two more things that need the person's yes to exactly that, checked in code: a file of theirs sent on to someone
// else (the wrong photo passed on cannot be taken back), and a page whose picture is one of their own photos made
// open to anyone with the link.

/** A yes to send one file to one contact's Impulse. */
export const SHARE_FILE = 'share_file'
/** A yes to make one page public, with the photo of theirs it has at the top. */
export const PUBLIC_PHOTO = 'public_photo'
/** A yes to pass a file on holds this long: a file sent later is asked about again. */
export const SHARE_YES_HOLDS_MS = 30 * 60_000

/** What the agent does once the person said yes, by kind, for the kinds that are carried out by a tool call. */
export const AFTER_YES: Record<string, (id: string) => string> = {
  [SHARE_FILE]: (id) => `send it now with send_file_to_contact and approval_id ${id}`,
  [PUBLIC_PHOTO]: (id) => `make the page public now with edit_page, public true and approval_id ${id}`,
}

// ---- Email -------------------------------------------------------------------

export interface Email {
  via: 'gmail' | 'outlook'
  /** The mailbox it goes from: a connected account's address, or '' for the only one. */
  account: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  body: string
  /** For a reply: Gmail's thread, and the Message-ID of the email it answers. */
  thread: string
  inReplyTo: string
  /** Files a Gmail draft carries, by name and size: sent with it, so part of what they say yes to. */
  files: string[]
  /** The Gmail draft it is, if it is one: it is sent from there, so no copy is left in Drafts. */
  draft?: string
}

const ADDRESS = /[^\s<>(),;:"']+@[^\s<>(),;:"']+/g
/** Every address in a header-like string ("Raj <raj@x.com>, priya@y.com"), lower case, once each, in order. */
export const addresses = (s: unknown): string[] => [...new Set((String(s ?? '').match(ADDRESS) ?? []).map((a) => a.toLowerCase()))].sort()

/**
 * An email in one standard form. What a yes covers is compared in this form, so the same email written again
 * (a space at the end of a line, Windows line endings, a name beside an address) is still the same email.
 */
export function emailOf(f: { via: Email['via']; account?: unknown; to?: unknown; cc?: unknown; bcc?: unknown; subject?: unknown; body?: unknown; thread?: unknown; inReplyTo?: unknown; files?: unknown; draft?: unknown }): Email {
  return {
    via: f.via,
    account: String(f.account ?? '').trim().toLowerCase(),
    to: addresses(f.to),
    cc: addresses(f.cc),
    bcc: addresses(f.bcc),
    subject: String(f.subject ?? '').replace(/\s+/g, ' ').trim(),
    body: String(f.body ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim(),
    thread: String(f.thread ?? ''),
    inReplyTo: String(f.inReplyTo ?? ''),
    files: (Array.isArray(f.files) ? f.files.map(String) : []).sort(),
    ...(f.draft ? { draft: String(f.draft) } : {}),
  }
}

/** What a yes to an email covers: who it goes to and from, what it says, what is attached, and the thread it joins. */
export function hashOf(e: Email): string {
  return createHash('sha256').update(JSON.stringify([e.via, e.account, e.to, e.cc, e.bcc, e.subject, e.body, e.files, e.thread, e.inReplyTo])).digest('hex')
}

/** The same email, ignoring where it sits (a draft, a thread): for finding the draft an email already is. */
export const sameWords = (a: Email, b: Email) => hashOf({ ...a, thread: '', inReplyTo: '' }) === hashOf({ ...b, thread: '', inReplyTo: '' })

// Shown whole up to here. Past it the start is shown and the rest counted, so the ask stays one message on
// every channel (SMS carries 1,600 characters). The yes still covers every word of it.
const SHOWN = 900

/** The message that shows the person an email and asks for their yes. */
export function emailAsk(e: Email, thread?: string): string {
  const from = e.account || (e.via === 'gmail' ? 'your Gmail' : 'your Outlook')
  let body = e.body
  if (body.length > SHOWN) {
    const cut = body.slice(0, SHOWN).replace(/\s+\S*$/, '')
    const left = body.split(/\s+/).filter(Boolean).length - cut.split(/\s+/).filter(Boolean).length
    body = `${cut}…\n(and ${left} more words)`
  }
  return [
    `Shall I send this email from ${from}?`,
    `To ${e.to.join(', ')}`,
    ...(e.cc.length ? [`Cc ${e.cc.join(', ')}`] : []),
    ...(e.bcc.length ? [`Bcc ${e.bcc.join(', ')}`] : []),
    e.subject ? `Subject "${e.subject}"` : 'No subject',
    ...(thread !== undefined ? [`A reply in the thread "${thread}"`] : []),
    ...(e.files.length ? [`Attached ${e.files.join(', ')}`] : []),
    '',
    body,
    '',
    'Reply 👍 to send it, or tell me what to change.',
  ].join('\n')
}

/** The fields of an email a send call was given, to check against what was approved. */
export function givenOf(i: Record<string, unknown>): Partial<Record<'to' | 'cc' | 'bcc' | 'subject' | 'body', unknown>> {
  return Object.fromEntries((['to', 'cc', 'bcc', 'subject', 'body'] as const).filter((k) => i[k] !== undefined && i[k] !== null).map((k) => [k, i[k]]))
}

/**
 * The email a yes was given to, checked: a yes to an email (not to a purchase or a question), for this mailbox,
 * stored as it was approved, and the same as anything the send call itself was given.
 */
export async function approvedEmail(userId: string, id: string, via: Email['via'], given: ReturnType<typeof givenOf> = {}): Promise<{ id: string; email: Email } | { refused: string }> {
  const y = await yesFor(userId, id, 'email', 'this email')
  if ('refused' in y) return y
  const stored = y.meta.email as Email | undefined
  if (!stored || stored.via !== via) return { refused: `that approval is for an email from their ${stored?.via ?? 'other mailbox'}, not from ${via}` }
  const email = emailOf(stored)
  if (hashOf(email) !== y.meta.hash) return { refused: 'the approved email does not match what they were shown. Show it to them again' }
  if (Object.keys(given).length && hashOf(emailOf({ ...email, ...given })) !== y.meta.hash) return { refused: 'this is not the email they said yes to. A changed email needs a new yes: show it with request_email_approval' }
  return { id: y.id, email }
}

/** What the agent is told when sending fails after the yes was used: it may or may not have gone. */
export const sendFailed = (err: unknown) => `Sending failed after their yes was used (${String((err as Error)?.message ?? err).slice(0, 200)}). The email may not have gone: check their Sent mail before showing it to them again for a new yes.`

/** Uses up a yes to an email, within their own daily limit. Returns why not, or nothing once it may be sent. */
export async function spendEmailYes(userId: string, id: string): Promise<string | undefined> {
  // Checked before the yes is used, so an email held back by the limit can still go tomorrow on the same yes.
  if (!(await allow(`mail:own:${userId}`, ceilings.ownMailPerPersonPerDay(), windows.DAY))) return `today's limit of ${ceilings.ownMailPerPersonPerDay()} emails from their own mailbox is used up. It resets tomorrow`
  if (!(await questions.useApproval(id))) return 'that yes was already used, once. Doing it again needs a new yes'
  return undefined
}

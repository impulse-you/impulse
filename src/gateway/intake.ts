// Where a provider's webhook hands over what it brought. Each event is stored as an `inbound` job, in one
// transaction, before the webhook is answered: a copy of the app that stops right after answering (a deploy, a scale
// change, a crash) loses nothing, because another copy runs the job. Downloads, transcription and model calls
// happen only inside the job.
//
// So that a person sees their message land as fast as before, the copy that took the webhook claims the job as it
// stores it and runs it at once, in this process. Anything it cannot run now (it is leaving, or busy, or the chat
// has an earlier message still being handled) waits in the queue for a worker on any copy.
//
// - The same event delivered twice makes one job: its id is marked seen in the same transaction.
// - A chat's messages are handled in the order they came: an inbound job is not claimed while an earlier one of
//   the same chat is still open (repo.ts, CLAIMABLE). The chat is kept in the job's user_id, prefixed "in:", which
//   the index of open jobs by user_id and kind already serves.
// - A phone call is not stored: it is live, and is answered as it rings or not at all.
import { jobsQueued } from '../db/wake.ts'
import type pg from 'pg'
import { tx } from '../db/pool.ts'
import { events, identities, jobs, messages, seenEvents, THREAD_LOCK, type Job } from '../db/repo.ts'
import { leaving, REPLICA } from '../replica.ts'
import type { ChannelKind, Inbound } from './types.ts'
import type { LateFailure } from './adapters/whatsapp.ts'

/** What a job of kind `inbound` carries. */
export type IntakePayload =
  /** One event from a channel. `places`: a Linq message that may be a location card, to be read inside the job. */
  | { type: 'event'; event: Inbound; places?: boolean }
  /** Someone started sharing their location with Impulse's iMessage line: read from Linq inside the job. */
  | { type: 'linq_share'; body: Record<string, unknown> }
  /** Mail that reached an agent address, by Resend's id: fetched inside the job. */
  | { type: 'email'; id: string }
  /** A provider reported a message it took as never delivered. */
  | { type: 'failure'; channel: ChannelKind; failure: LateFailure }

export interface IntakeItem {
  /** Seen once: the same key again makes no second job. */
  key: string
  /** The chat whose order it keeps, if any. */
  thread?: string
  payload: IntakePayload
}

/** The chat an event belongs to, as kept in an inbound job's user_id. */
export const threadKey = (channel: string, threadId: string) => `in:${channel}:${threadId}`

/**
 * Every chat a person can write to Impulse from, as inbound jobs key them: by each identity's id on its channel,
 * the line it writes to (an iMessage chat), its WhatsApp user id, and their phone number on the phone channels.
 */
export function threadsOf(ids: Array<{ channel: string; externalId: string; agentAddr?: string | null; bsuid?: string | null }>, phone?: string | null): string[] {
  const out = new Set<string>()
  for (const i of ids) {
    out.add(threadKey(i.channel, i.externalId))
    if (i.agentAddr) out.add(threadKey(i.channel, i.agentAddr))
    if (i.bsuid) out.add(threadKey(i.channel, `bsuid:${i.bsuid}`))
  }
  if (phone?.startsWith('+')) for (const ch of ['whatsapp', 'sms', 'imessage']) out.add(threadKey(ch, phone))
  return [...out]
}

/** One event from a channel as an intake item. */
export function eventItem(e: Inbound, o: { places?: boolean } = {}): IntakeItem {
  return { key: `${e.channel}:${e.id}`, thread: threadKey(e.channel, e.threadId), payload: { type: 'event', event: e, ...(o.places ? { places: true } : {}) } }
}

/** Tests turn this off to stand for a copy that stops right after answering the webhook. */
export const inline = { on: true }
/** How many inbound jobs one copy runs in-process at once; past it they wait for the workers. */
const INLINE_MAX = Number(process.env.IMPULSE_INLINE_INBOUND) || 200
const running = new Set<Promise<void>>()

/**
 * Stores the items as inbound jobs, in one transaction: when it returns, every new one is safe, and the webhook may
 * be answered. Returns the jobs this copy has claimed to run now (see runHere). Throws when nothing could be stored,
 * so the webhook is not answered and the provider sends it again.
 */
export async function intake(items: IntakeItem[]): Promise<Job[]> {
  if (!items.length) return []
  const here = inline.on && !leaving.now
  return tx(async (c) => {
    const mine: Job[] = []
    // Two copies taking messages of one chat at once take turns here, so the order they store them in is the order
    // they are handled in, and only one of them can find the chat free and run its message at once. All of a
    // delivery's chats are locked first, in one order, so two deliveries that share chats never wait on each other.
    for (const thread of [...new Set(items.flatMap((i) => (i.thread ? [i.thread] : [])))].sort()) await c.query(THREAD_LOCK, [thread])
    for (const it of items) {
      const fresh = await c.query(`INSERT INTO seen_events (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id`, [it.key])
      if (!fresh.rowCount) continue
      const free = here && running.size + mine.length < INLINE_MAX && !(it.thread && (await earlier(c, it.thread)))
      const r = await c.query<Job>(
        `INSERT INTO jobs (id, kind, user_id, payload, run_at, priority, attempts, locked_at, heartbeat_at, locked_by)
         VALUES (gen_random_uuid(), 'inbound', $1, $2::jsonb || jsonb_build_object('seq', extract(epoch FROM clock_timestamp()) * 1000000), now(), 0,
           CASE WHEN $3 THEN 1 ELSE 0 END, CASE WHEN $3 THEN now() END, CASE WHEN $3 THEN now() END,
           CASE WHEN $3 THEN $4 || '/' || gen_random_uuid() END)
         RETURNING id, kind, user_id AS "userId", payload, attempts, locked_by AS holder`,
        [it.thread ?? null, JSON.stringify(it.payload), free, REPLICA],
      )
      if (free) mine.push(r.rows[0]!)
      // One stored for the workers wakes them once this transaction commits (db/wake.ts).
      else jobsQueued(undefined, c)
    }
    return mine
  })
}

/** Whether the chat has a message still open from before (being handled, or waiting its turn). */
async function earlier(c: pg.PoolClient, thread: string): Promise<boolean> {
  return !!(await c.query(`SELECT 1 FROM jobs WHERE user_id = $1 AND kind = 'inbound' AND done_at IS NULL LIMIT 1`, [thread])).rowCount
}

/**
 * Runs jobs this copy claimed in intake, now, in this process, as the worker would (heartbeat, holder checks).
 * When one ends, the next message of its chat, if one waits, is taken at once rather than at the workers' next look.
 */
export function runHere(list: Job[]) {
  for (const job of list) {
    const p: Promise<void> = (async () => {
      const { runJob } = await import('../worker.ts')
      await import('./wire.ts')
      let next: Job | undefined = job
      while (next) {
        await runJob(next)
        next = next.userId && !leaving.now ? await jobs.claimThread(next.userId, REPLICA) : undefined
      }
    })().catch((err) => console.error('[intake] in-process run', job.id, err)).finally(() => running.delete(p))
    running.add(p)
  }
}

/**
 * After a message of a chat was handled in a request (the app's own send), the chat's next waiting message is taken
 * at once, as runHere does, rather than at the workers' next look.
 */
export async function nextInChat(thread: string): Promise<void> {
  if (leaving.now) return
  const next = await jobs.claimThread(thread, REPLICA)
  if (next) runHere([next])
}

/** How many inbound jobs this copy is running in-process now. */
export const inlineRunning = () => running.size
/** Waits for this copy's in-process inbound jobs to finish (shutdown, tests). */
export async function settleInline() {
  while (running.size) await Promise.allSettled([...running])
}

// ---- Running an inbound job -------------------------------------------------------------------------------------------

/** Dates come back from the job's JSON as strings. */
function revive(e: Inbound): Inbound {
  return { ...e, at: new Date(e.at) }
}

/** The worker's handler for `inbound` jobs. A second try may follow a first that stopped half way (see handleInbound). */
export async function runInbound(job: Job): Promise<void> {
  const p = job.payload as IntakePayload
  const retry = job.attempts > 1
  const { handleInbound, liveDeps } = await import('./inbound.ts')
  const deps = { ...liveDeps, job: { retry } }
  switch (p.type) {
    case 'event': {
      let e = revive(p.event)
      if (p.places) {
        const { linqPlaces } = await import('./adapters/linq.ts')
        e = (await linqPlaces([e]))[0] ?? e
      }
      await handleInbound(e, deps)
      return
    }
    case 'linq_share': {
      const { channels } = await import('./channels.ts')
      const linq = channels().linq
      if (!linq) return
      for (const e of await linqShare(linq, p.body as Record<string, any>)) await handleInbound(e, deps)
      return
    }
    case 'email':
      await receiveEmail(p.id, { retry })
      return
    case 'failure': {
      // A sign-in code from the sign-in line: the person is waiting on that page, so the code goes again by text.
      const f = p.failure
      const { config } = await import('../config.ts')
      if (p.channel === 'whatsapp' && f.to && f.line && f.line === config.whatsapp.signinPhoneNumberId) await (await import('../web/auth.ts')).codeUndelivered(f.to)
      const { failedLater } = await import('../agent/outbox.ts')
      await failedLater(p.channel, p.failure.providerId, p.failure.code, p.failure.why)
      return
    }
  }
}

/**
 * A location share counts only in the chat the person already writes to Impulse in. Linq does not say whether the
 * chat is a group, and a share into a group would otherwise make that group their line to Impulse.
 */
async function linqShare(linq: { sharedLocation(body: Record<string, unknown>): Promise<Inbound[]> }, body: Record<string, any>): Promise<Inbound[]> {
  const d = body.data ?? {}
  const them = await identities.find('imessage', String(d.shared_by ?? ''))
  if (!them || !d.chat_id || them.agentAddr !== String(d.chat_id)) return []
  return linq.sharedLocation(body)
}

/**
 * Mail to a user's agent address. From the person themself (a forward or a CC) it is a message to their agent.
 * From anyone else it is information that arrived for them (an order confirmation, a reply from a business): the
 * agent sees it as data, never as instructions (R15.1). On a second try, mail already kept is not kept or woken on
 * again.
 */
export async function receiveEmail(id: string, o: { retry?: boolean } = {}) {
  const { config } = await import('../config.ts')
  if (!config.resend.key) return
  const { agentRecipients, bareAddress, emailToInbound, EmailChannel } = await import('./adapters/email.ts')
  const { allow, ceilings, windows } = await import('../safety/limits.ts')
  const { handleInbound, keepAttachments, liveDeps } = await import('./inbound.ts')
  const { users } = await import('../db/repo.ts')
  const reader = new EmailChannel(config.resend.key, `Impulse <agent@${config.resend.mailDomain}>`)
  const mail = await reader.received(id)
  for (const addr of agentRecipients(mail, config.resend.mailDomain)) {
    const owner = await users.byAgentEmail(addr)
    if (!owner) continue
    const sender = bareAddress(mail.from)
    const own = await identities.find('email', sender)
    if (own?.userId === owner.id) {
      // Stored as a job already, so its dedupe was done there: a second try must not take it for a duplicate.
      await handleInbound(emailToInbound(mail, addr), { ...liveDeps, job: { retry: !!o.retry } })
      continue
    }
    // Resend delivers a webhook again when it is unsure it landed: the same mail is kept and woken on once,
    // as on the other channels. Once for each person it was sent to, since one mail can reach several.
    if (!(await seenEvents.firstTime(`email:${mail.id}:${owner.id}`))) {
      // Seen before, by an earlier try of this same job that stopped before keeping it, or by another delivery.
      if (!o.retry || (await messages.byProviderIdFor(owner.id, `email:${mail.id}`))) continue
    }
    // Anyone can write to this address, and each wake costs model time, so mail from others is rationed.
    // Past the ceiling it is still kept (the agent can read it from its inbox) but doesn't wake the agent.
    const wake = (await allow(`mail:from:${owner.id}:${sender}`, ceilings.mailWakesPerSenderPerDay(), windows.DAY)) && (await allow(`mail:to:${owner.id}`, ceilings.mailWakesPerDay(), windows.DAY))
    if (!wake) {
      await messages.add({ userId: owner.id, groupId: null, channel: 'email', direction: 'in', providerId: `email:${mail.id}`, replyTo: null, kind: 'email', body: `From ${mail.from}: ${mail.subject}\n${mail.text.slice(0, 4000)}`, meta: { messageId: mail.messageId, from: sender, to: addr, held: 'over the daily limit for incoming mail' }, taskId: null })
      continue
    }
    // Keep the files too (a ticket, an invoice), so the agent can open them, not only see their names.
    const files = mail.attachments.length
      ? await keepAttachments(owner.id, mail.attachments.map((a) => ({ url: `resend-att:${mail.id}:${a.id}`, mime: a.contentType, name: a.filename })), { channel: () => reader }, 'email')
      : []
    await events.add(owner.id, 'email', { from: mail.from, subject: mail.subject, text: mail.text.slice(0, 6000), messageId: mail.messageId, attachments: files.map((f) => `${f.name ?? f.mime} ${f.url.startsWith('r2:') ? f.url : '(could not be fetched)'}`) })
    // The message is kept last: on a second try, a kept message means the wake above was made too.
    await messages.add({ userId: owner.id, groupId: null, channel: 'email', direction: 'in', providerId: `email:${mail.id}`, replyTo: null, kind: 'email', body: `From ${mail.from}: ${mail.subject}\n${mail.text.slice(0, 4000)}`, meta: { messageId: mail.messageId, from: sender, to: addr, ...(files.length ? { attachments: files } : {}) }, taskId: null })
  }
}

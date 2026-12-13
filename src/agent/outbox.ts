// Sends a message to a user on the right channel, through the policy, and
// records it. The agent's tools, the scheduler and the nudge all use this;
// nothing else talks to a channel directly.
import { taskTopic } from '../chat/topics.ts'
import type { ChatCard } from '../../shared/chat.ts'
import { events, identities, messages, users, type Identity, type User } from '../db/repo.ts'
import { channels } from '../gateway/channels.ts'
import { deliver, errorCode, fitsVoice, tooFast } from '../gateway/deliver.ts'
import type { Attachment, Channel, ChannelKind, Outbound } from '../gateway/types.ts'
import { localDay, mayDeliver, type Origin, type PolicyResult } from './policy.ts'
import { plain, typingPause } from './humanize.ts'
import { config } from '../config.ts'
import { appReachable, Unalerted } from '../gateway/adapters/app.ts'
import { emailRefused, windows } from '../safety/limits.ts'
import { fromAddress } from '../mail/agent-mail.ts'
import { heldJob, JobLost } from '../held.ts'

/**
 * The identity to reach a user on. A reply goes where they wrote (prefer). Anything Impulse starts goes to the
 * app they asked for (set_channel_choice), else the one they use most, else the one they chose at sign-up.
 *
 * The Impulse app counts only when the person can be alerted there: its chat is open, or they have
 * notifications on. Otherwise the message goes to the next channel they use, so nothing waits unseen in a
 * closed app (it still shows there). When nothing else can carry it, it is kept in the app rather than lost.
 * `pinned` names a channel that must be used whatever else is true (a reaction goes where its message is).
 */
export async function route(user: User, prefer?: string, o: { pinned?: boolean } = {}): Promise<Identity | undefined> {
  const ids = await identities.forUser(user.id)
  const app = ids.find((i) => i.channel === 'app')
  if (o.pinned && prefer) {
    const p = ids.find((i) => i.channel === prefer && i.channel !== 'email')
    if (p) return p
  }
  const reachable = app ? await appReachable(user.id) : false
  const usable = ids.filter((i) => i.channel !== 'email' && (i.channel !== 'app' || reachable))
  if (prefer) {
    const p = usable.find((i) => i.channel === prefer)
    if (p) return p
  }
  const main = user.channelChoice ?? (await messages.mainChannel(user.id))
  return usable.find((i) => i.channel === main) ?? usable.find((i) => i.channel === user.channelChoice) ?? usable.find((i) => i.channel === user.homeChannel) ?? usable[0] ?? app
}

/** How to address a user on a channel: the thread id the adapter expects. */
export function threadOf(id: Identity): string {
  if (id.channel === 'imessage') return id.agentAddr ?? id.externalId // Linq chat id
  if (id.channel === 'whatsapp' && !id.externalId.startsWith('+') && id.bsuid) return `bsuid:${id.bsuid}`
  return id.externalId
}

/**
 * How many check-ins Impulse has started with this person today, by their own day. By the wake, not by the
 * message: one check-in sent as a text and its link is one.
 */
async function unpromptedToday(user: User, now: Date): Promise<number> {
  const rows = await messages.unpromptedSince(user.id, new Date(now.getTime() - 2 * 86400_000))
  const today = localDay(now, user.timeZone)
  return new Set(rows.filter((r) => localDay(r.createdAt, user.timeZone) === today).map((r) => r.wake)).size
}

/**
 * Why the send would hold back a message Impulse starts itself to this person now (the day's ceiling reached,
 * policy.ts MOST_CHECKINS_A_DAY), or undefined. The check-in and evening looks ask it first, so neither wakes a reply turn, on the main model, whose
 * message mayDeliver would only block at the end. The same rule as the send, from the same count. Quiet hours and
 * channel windows are left to the send: the looks run only in the person's day.
 */
export async function heldBack(user: User, now = new Date()): Promise<'daily_cap' | undefined> {
  const verdict = mayDeliver({ origin: 'checkin', channel: 'app', now, timeZone: user.timeZone, lastUserMsgAt: user.lastUserMsgAt, unpromptedToday: await unpromptedToday(user, now), hasLink: false })
  return !verdict.ok && verdict.reason === 'daily_cap' ? verdict.reason : undefined
}

export interface SendResult {
  sent: boolean
  messageId?: string
  channel?: ChannelKind
  blocked?: PolicyResult
  /** The channel that refused it, and the provider's code, when it went another way instead. */
  refused?: { channel: ChannelKind; code: string }
  /** Not sent, but kept for them until they next write (see sendToUser). */
  held?: boolean
}

/**
 * The next way to reach a person, leaving out the channels in `tried`: the app they asked for, else the one they
 * use most, else the one they signed up on. As Instinct does past WhatsApp's 24 hours, and the same when a channel
 * refuses a message. The Impulse app counts only when they would be alerted there. Email is never one of these.
 */
async function nextWay(user: User, tried: string[], now: Date): Promise<string | undefined> {
  const ids = await identities.forUser(user.id)
  const reachable = ids.some((i) => i.channel === 'app') && !tried.includes('app') && (await appReachable(user.id, now))
  const others = ids.map((i) => i.channel).filter((c) => !tried.includes(c) && c !== 'email' && (c !== 'app' || reachable) && channels().get(c as ChannelKind))
  const used = await messages.channelsByUse(user.id, now)
  return others.find((c) => c === user.channelChoice) ?? used.find((c) => others.includes(c)) ?? others.find((c) => c === user.homeChannel) ?? others[0]
}

/**
 * Sends what one channel could not carry by the next way that reaches the person (`others`), else keeps it in the
 * Impulse app when they have it (the app has no 24-hour rule, and it is read when they open it), else, for what
 * they asked for, by email. Undefined when there is no way left.
 */
async function another(user: User, message: Outbound, o: SendOptions, tried: string[], now: Date, others = true): Promise<SendResult | undefined> {
  // Their message's id means nothing on another channel.
  const moved: Outbound = message.kind === 'text' && message.replyTo ? { ...message, replyTo: undefined } : message
  // Recorded with the message: the channel it was meant for.
  const instead = { ...o, insteadOf: o.insteadOf ?? tried[0], pinned: true, now }
  const next = others ? await nextWay(user, tried, now) : undefined
  if (next) return sendVia(user, moved, { ...instead, channel: next }, tried)
  if (!tried.includes('app') && (await identities.forUser(user.id)).some((i) => i.channel === 'app')) return sendVia(user, moved, { ...instead, channel: 'app' }, tried)
  if ((o.asked || o.userScheduled) && !tried.includes('email')) return byEmail(user, moved, instead, tried)
  return undefined
}

/**
 * The last resort, and only for what the person asked for: a reminder or schedule they set, the outcome of a task
 * they started, the line saying a turn failed. Impulse is used from messaging apps first, and its email is where
 * people forward things to it, so nothing else Impulse says goes there; a follow-up it sends unprompted never does.
 * It goes from their Impulse address to the one they signed up with.
 */
async function byEmail(user: User, message: Outbound, o: SendOptions, tried: string[]): Promise<SendResult | undefined> {
  const to = (await identities.forUser(user.id)).find((i) => i.channel === 'email')?.externalId
  const ch = to && user.agentEmail ? channels().get('email', { emailFrom: fromAddress(user) }) : undefined
  if (!to || !ch || (message.kind !== 'text' && message.kind !== 'voice_note')) return undefined
  if (await emailRefused(user.id, [to])) return undefined
  // An email carries no files of ours: their links go in the words.
  const words = plain(message.kind === 'voice_note' ? message.transcript : [message.text, ...(message.attachments ?? []).map((a) => a.url)].filter(Boolean).join('\n\n'))
  let messageId: string
  try {
    messageId = (await deliver(ch, to, { kind: 'text', text: `Subject: A message from your Impulse\n${words}` })).messageId
  } catch (err) {
    const why = String(err instanceof Error ? err.message : err).slice(0, 300)
    console.error(`[outbox] could not email ${user.id} (${o.origin}):`, why)
    await alertRefused(user, 'email', why, err, o)
    return undefined
  }
  // Kept apart from the delivery, as for every channel (see record): a failed record is not a refusal.
  await record(user, 'email', { userId: user.id, groupId: null, channel: 'email', direction: 'out', providerId: messageId || null, replyTo: null, kind: 'text', body: words, meta: { ...recorded(o, tried) }, taskId: o.taskId ?? null })
  await users.touch(user.id, 'agent')
  return { sent: true, messageId, channel: 'email' }
}

/**
 * What is kept with a message Impulse sent, so that if its provider reports later that it never arrived, it can be
 * sent on the same way (failedLater): why it was sent, whether email may carry it, and the channels already tried,
 * so it never goes back to one that refused it.
 */
const recorded = (o: SendOptions, tried: string[]) => ({
  origin: o.origin,
  // The job that sent it: a retry of that job reads what it already said by this (turn.ts).
  ...(heldJob() ? { job: heldJob() } : {}),
  ...(o.notice ? { notice: o.notice } : {}),
  ...(o.insteadOf ? { insteadOf: o.insteadOf } : {}),
  ...(o.card ? { card: o.card } : {}),
  ...(tried.length ? { tried } : {}),
  ...(o.asked || o.userScheduled ? { asked: true } : {}),
})

/** What a person who wrote is told when Impulse could not answer: plain, sent without a model. */
export const GAVE_UP = "Sorry, something went wrong on my side and I couldn't finish that. Could you send it again?"

/**
 * A provider took a message and reported later that it never reached the person. WhatsApp reports its billing
 * error 131042 this way, as a "failed" status, not as an error on the send; Linq and Twilio report theirs the same
 * way. The owner hears of the code, and the message goes by the next way that reaches them, as a refused send does.
 * The row is marked first, so a report that comes twice never sends it twice. When nothing carries it, a reply is
 * followed by the one line saying so (email allowed, once an hour), and anything else is kept for when they write.
 */
export async function failedLater(kind: ChannelKind, providerId: string, code: string, why: string): Promise<void> {
  const row = await messages.failedLater(kind, providerId, code)
  const meta = (row?.meta ?? {}) as { origin?: Origin; notice?: string; tried?: string[]; asked?: boolean; attachments?: Attachment[]; audio?: { url: string; mime: string } }
  const o: SendOptions = { origin: meta.origin ?? 'reply', ...(row?.taskId ? { taskId: row.taskId } : {}), ...(meta.notice ? { notice: meta.notice } : {}), ...(meta.asked ? { asked: true } : {}) }
  const user = row?.userId && !row.groupId ? await users.byId(row.userId) : undefined
  // The provider's own reason is kept in the log, with what kind of thing it was and never what it said: the
  // webhook's body is gone once its job is done, so this line is all there is to go by afterwards.
  console.error(`[outbox] ${kind} reported ${row ? `a ${row.kind === 'voice_note' ? 'voice note' : row.kind}${row.userId ? ` to ${row.userId}` : ''} (${o.origin})` : 'something not on record'} failed after it was taken (#${code}): ${reasonOf(why)}`)
  // Before anything else, and even for a message not on record (a sign-in code, a reaction): the owner needs to know.
  await alertRefused(user, kind, `${why} (#${code})`, why, o, reasonOf(why))
  if (!user || user.status === 'deleted') return
  const message: Outbound | undefined = row!.kind === 'text' ? { kind: 'text', text: row!.body ?? '', ...(meta.attachments?.length ? { attachments: meta.attachments } : {}) }
    : row!.kind === 'voice_note' && meta.audio ? { kind: 'voice_note', audio: meta.audio, transcript: row!.body ?? '' } : undefined
  if (!message) return // a reaction stays with its message
  const tried = [...(meta.tried ?? []), kind]
  const now = new Date()
  const r = await another(user, message, o, tried, now).catch(() => undefined)
  if (r?.sent) return
  if (o.origin !== 'reply') {
    if (keepable(message, o)) await keep(user, message, o)
    return
  }
  const lastLine = await messages.lastNoticeAt(user.id, 'gave_up')
  if (o.notice === 'gave_up' || (lastLine && now.getTime() - lastLine.getTime() < 3600_000)) return
  await another(user, { kind: 'text', text: GAVE_UP }, { origin: 'reply', asked: true, notice: 'gave_up' }, tried, now).catch(() => undefined)
}

/**
 * Tells the people who run Impulse that a channel refused a message: once an hour for each code on each channel,
 * since one account problem (a WhatsApp billing error) refuses every message and is news once, not once per
 * person. It names the channel and code, and the provider's reason when it gave one later, never what was sent. A
 * code that is about one person's chat says so. WhatsApp's test number is the exception: each person it refuses is
 * a separate fix in Meta's dashboard. An alert that could not be sent is not alerted about, or a
 * broken channel would loop on itself.
 */
async function alertRefused(user: User | undefined, kind: ChannelKind, why: string, err: unknown, o: SendOptions, reason?: string): Promise<void> {
  if (o.notice === 'alert' || tooFast(err)) return
  const code = errorCode(why)
  const { alertOwner } = await import('../safety/alerts.ts')
  const test = !!user && kind === 'whatsapp' && (code === '131030' || /allowed list/i.test(why))
  const said = reason ? ` (${reason})` : ''
  await alertOwner(test ? `whatsapp-recipient:${user!.id}` : `refused:${kind}:${code}`, test
    ? `Impulse could not reply on WhatsApp to a new person (number ending ${user!.phone.slice(-4)}). Meta's test number only messages numbers registered in Meta's dashboard (WhatsApp, API Setup, "To"). Add them there, or move to a real WhatsApp number.`
    : ONE_PERSON[kind]?.has(code)
      ? `${kind} refused a message to one person with error ${code}${said}. That code is about their chat and not the account, and what was refused is sent another way when they have one.`
      : `${kind} refused a message with error ${code}${said}. People on ${kind} may not be getting messages until it is fixed, so check that account with the provider.`, windows.HOUR, { canWait: !test && !!ONE_PERSON[kind]?.has(code) })
}

/**
 * The codes that are about one person's chat, not the account: WhatsApp's closed 24 hours (131047) and a number it
 * cannot deliver to (131026). The owner is still told, once an hour for each, but not that everyone may be affected.
 */
const ONE_PERSON: Partial<Record<ChannelKind, Set<string>>> = { whatsapp: new Set(['131047', '131026']) }

/** A provider's reason as it is logged and told: its own words, cut short, with any long number (a phone) left out. */
const reasonOf = (why: string) => why.replace(/\+?\d[\d\s-]{6,}\d/g, '…').slice(0, 240)

type SendOptions = {
  origin: Origin
  channel?: string
  taskId?: string | null
  /** A reminder or brief they set: it may go at night, and by email as the last resort. */
  userScheduled?: boolean
  /** It cannot wait for their morning (policy.ts): it may go at night, and past the day's ceiling. */
  urgent?: boolean
  /** The person asked for this (the outcome of a task they started, the line saying a turn failed): it may go by email as the last resort. */
  asked?: boolean
  now?: Date
  notice?: string
  pinned?: boolean
  /** The channel it was meant for, when it goes another way. */
  insteadOf?: string | undefined
  /** A card the Android app draws in place of this message's words (agent/cards.ts), kept with the message. */
  card?: ChatCard
  /** The thread of the app's chat it answers in (chat/topics.ts). Anywhere else a message is in no thread. */
  topic?: string | undefined
}

/** "Answer…\n\nhttps://source" → ["Answer…", "https://source"] on chat channels; anything else stays whole. */
export function splitReference(text: string, channel: string): string[] {
  if (channel === 'email') return [text]
  const m = text.match(/^([\s\S]*\S)\n\s*\n(https?:\/\/\S+)\s*$/)
  // Our own links (a secure form, a page we made) belong with the sentence that introduces them.
  if (!m || m[2]!.startsWith(config.publicUrl)) return [text]
  return [m[1]!, m[2]!]
}

/** When we last sent to each person from this process, to pace a run of messages. */
const lastSent = new Map<string, number>()

export async function sendToUser(user: User, message: Outbound, o: SendOptions = { origin: 'reply' }): Promise<SendResult> {
  const r = await sendVia(user, message, o, [])
  if (!r.sent && r.blocked?.ok === false && r.blocked.reason === 'whatsapp_window' && keepable(message, o)) {
    await keep(user, message, o)
    return { ...r, held: true }
  }
  return r
}

/** Only what Impulse started may be kept: never a reply (it answers what they said then), an alert or a reaction. */
const keepable = (message: Outbound, o: SendOptions) => o.origin !== 'reply' && o.notice !== 'alert' && (message.kind === 'text' || message.kind === 'voice_note')

/**
 * Keeps what nothing could carry (WhatsApp's 24 hours had passed and no other way reaches them), rather than
 * losing it, as the first news after connecting an account is kept. It wakes nobody; it waits until they next
 * write, and that wake lists it so the reply can mention it if it still matters (turn.ts). A week on, it is dropped.
 */
async function keep(user: User, message: Outbound, o: SendOptions): Promise<void> {
  const text = message.kind === 'voice_note' ? message.transcript : message.kind === 'text' ? message.text : ''
  const files = message.kind === 'text' ? (message.attachments ?? []).map((a) => a.url) : []
  await events.keep(user.id, 'held', { text, origin: o.origin, ...(files.length ? { files } : {}), ...(o.taskId ? { taskId: o.taskId } : {}) })
}

/** sendToUser, with the channels already tried for this message (each refused it, or could not carry it). */
async function sendVia(user: User, message: Outbound, o: SendOptions, tried: string[]): Promise<SendResult> {
  const now = o.now ?? new Date()
  // A reaction goes to the channel of the message it is put on: its target means nothing anywhere else.
  const on = message.kind === 'reaction' ? await messages.byProviderIdFor(user.id, message.target) : undefined
  const id = on ? await route(user, on.channel, { pinned: true }) : await route(user, o.channel, { pinned: !!o.pinned })
  // No app to reach them on at all (signed up on the web, not written yet): nothing to do with WhatsApp's window.
  if (!id) return { sent: false, blocked: { ok: false, reason: 'no_channel' } }
  const kind = id.channel as ChannelKind
  const ch = channels().get(kind)
  if (!ch) throw new Error(`channel ${kind} is not configured`)
  // A voice note made for another channel, that comes here because that one refused it or its 24 hours ran out,
  // goes as its words when this channel plays another format or a smaller file (an OGG note is no voice memo on
  // iMessage). Reading it again here would take minutes for a long note, in the middle of a send or a webhook.
  if (message.kind === 'voice_note' && !fitsVoice(message.audio, ch.capabilities)) message = { kind: 'text', text: message.transcript }
  const text = message.kind === 'text' ? message.text : ''
  const verdict = mayDeliver({
    origin: o.origin,
    channel: kind,
    now,
    timeZone: user.timeZone,
    // WhatsApp's 24 hours run from their last message on WhatsApp, not from a text sent somewhere else.
    // (Someone with no WhatsApp message on record is judged by when they last wrote at all, as before.)
    lastUserMsgAt: kind === 'whatsapp' ? ((await messages.lastInboundAt(user.id, 'whatsapp')) ?? user.lastUserMsgAt) : user.lastUserMsgAt,
    unpromptedToday: await unpromptedToday(user, now),
    hasLink: /https?:\/\//.test(text),
    ...(o.userScheduled ? { userScheduled: true } : {}),
    ...(o.urgent ? { urgent: true } : {}),
  })
  if (!verdict.ok) {
    // WhatsApp will not carry a message more than a day after they last wrote there (an approved template
    // would; Meta has not granted one). A follow-up that falls outside it goes by another way the person
    // already uses, if there is one, so it is not silently dropped. An answer to what they just said stays
    // where they asked, unless it is already on its way elsewhere because a channel refused it. A reaction stays
    // with its message, which is on WhatsApp only (it would come back here, and round again, for ever).
    if (verdict.reason === 'whatsapp_window' && message.kind !== 'reaction') {
      const r = await another(user, message, o, [...tried, kind], now, tried.length > 0 || (!o.channel && o.origin !== 'reply'))
      if (r) return r
    }
    return { sent: false, channel: kind, blocked: verdict }
  }
  // iMessage: the first time, send Impulse's contact card so the line is saved by name (R2.4).
  if (kind === 'imessage' && !(await messages.sentOn(user.id, 'imessage'))) await deliver(ch, threadOf(id), { kind: 'contact_card' }).catch(() => {})
  // A chat reply goes out like a person texting: one plain message, after a
  // typing indicator and a short pause.
  // A link to a page Impulse made them unasked (private) opens for them alone, without a sign-in, from a chat app or
  // mail (pages/views.ts). In the app they are signed in already, so it stays as it is.
  // The view links go out, and only the links they stand for are kept (views.ts unviewed).
  const asked = message
  const swapped = new Map<string, string>()
  const views = await import('../pages/views.ts')
  if (kind !== 'app' && message.kind === 'text' && /https?:\/\//.test(message.text)) message = { ...message, text: await views.withViewLinks(user.id, message.text, now, swapped) }
  const kept = (text: string) => (swapped.size ? views.unviewed(text, swapped) : text)
  // A reference link on its own line at the end goes out as its own message, so it shows as a preview card.
  const parts: Outbound[] = message.kind === 'text' && !message.attachments?.length
    ? splitReference(plain(message.text), kind).map((text, n) => ({ ...message, text, ...(n > 0 ? { replyTo: undefined } : {}) }))
    : message.kind === 'text' ? [{ ...message, text: plain(message.text) }] : [message]
  const typer = ch as Channel & { typing?: (id: string) => Promise<void> }
  let messageId = ''
  // In the app it goes in the thread it answers, or the one the work it reports on was started in.
  const topicId = kind === 'app' ? (o.topic ?? (o.taskId ? await taskTopic(user.id, o.taskId) : undefined)) : undefined
  const inTopic = (p: Outbound): Outbound => (topicId && (p.kind === 'text' || p.kind === 'voice_note') ? { ...p, topic: topicId } : p)
  for (const [n, part] of parts.entries()) {
    if (part.kind === 'text' && typer.typing) {
      // Time since they last wrote (or since our last message, in a run of messages) already counts as typing.
      const since = Math.max(user.lastUserMsgAt?.getTime() ?? 0, lastSent.get(user.id) ?? 0)
      const pause = typingPause(part.text, since ? Date.now() - since : 0)
      if (pause) {
        const target = kind === 'whatsapp' ? (await messages.lastInboundProviderId(user.id, 'whatsapp')) : threadOf(id)
        if (target) await typer.typing(target)
        await new Promise((r) => setTimeout(r, pause))
      }
    }
    try {
      try {
        messageId = (await deliver(ch, threadOf(id), inTopic(part))).messageId
      } catch (err) {
        // A reply that can't be threaded (an id the channel doesn't accept) still has to arrive.
        if (part.kind !== 'text' || !part.replyTo || err instanceof JobLost || err instanceof Unalerted) throw err
        console.warn(`[outbox] threaded send failed on ${kind}, sending unthreaded:`, String(err).slice(0, 160))
        messageId = (await deliver(ch, threadOf(id), inTopic({ ...part, replyTo: undefined }))).messageId
      }
    } catch (err) {
      // Not a refusal: another worker took this job over and sends this itself (held.ts). Nothing goes another way.
      if (err instanceof JobLost) throw err
      // Never silent: a message that could not be delivered is logged, and the people who run Impulse hear of it.
      const why = String(err instanceof Error ? err.message : err).slice(0, 300)
      console.error(`[outbox] could not send to ${user.id} on ${kind} (${o.origin}):`, why)
      // A notification no device took is one person's phone, not a channel the owner can fix.
      if (!(err instanceof Unalerted)) await alertRefused(user, kind, why, err, o)
      // "Too fast" is not a refusal: the job that sent it tries again later, on the same channel (busyFor in
      // worker.ts). A reaction belongs to its message, which is on this channel only.
      if (tooFast(err) || message.kind === 'reaction' || message.kind === 'contact_card') throw err
      // Never silent: what this channel refused goes by the next way that reaches them, from the part it stopped
      // at. A billing problem once stopped every WhatsApp text from Instinct for days while people waited.
      const rest: Outbound = n === 0 ? asked : { kind: 'text', text: kept(parts.slice(n).map((p) => (p.kind === 'text' ? p.text : '')).join('\n\n')) }
      const code = errorCode(why)
      const r = await another(user, rest, o, [...tried, kind], now).catch(() => undefined)
      if (r?.sent) return { ...r, refused: { channel: kind, code } }
      // Nothing else carries it: it stays in the app, unalerted, rather than nowhere.
      if (err instanceof Unalerted) messageId = err.messageId
      else throw new Error(`Not delivered: ${kind} refused it (error ${code}: ${why.slice(0, 160)}) and nothing else reaches them, so they have not seen it.`, { cause: err })
    }
    await record(user, kind, {
      userId: user.id, groupId: null, channel: kind, direction: 'out', providerId: messageId || null,
      topicId: topicId ?? null,
      replyTo: part.kind === 'text' ? (part.replyTo ?? null) : null,
      kind: part.kind, body: part.kind === 'text' ? kept(part.text) : part.kind === 'reaction' ? part.emoji : part.kind === 'voice_note' ? part.transcript : null,
      meta: { ...recorded(o, tried), ...(part.kind === 'reaction' ? { target: part.target } : {}), ...(part.kind === 'text' && part.attachments?.length ? { attachments: part.attachments } : {}), ...(part.kind === 'voice_note' ? { audio: part.audio } : {}) }, taskId: o.taskId ?? null,
    })
  }
  lastSent.set(user.id, Date.now())
  await users.touch(user.id, 'agent')
  return { sent: true, messageId, channel: kind }
}

/**
 * Keeps a message that has been delivered. It is not part of the delivery's own try: a failure here is not a
 * refusal, and moving the message to another way would send it twice. It is tried again for a few seconds, since
 * the record is what a wake run again reads to know it has already answered (turn.ts), and in the app the record is
 * the message itself. If it still cannot be kept, the owner hears, and the send still counts as made.
 */
export const RECORD_WAITS_MS = [200, 1000, 3000]
async function record(user: User, kind: ChannelKind, m: Parameters<typeof messages.add>[0]): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await messages.add(m)
      return
    } catch (err) {
      if (i >= RECORD_WAITS_MS.length) {
        console.error(`[outbox] a message delivered to ${user.id} on ${kind} could not be recorded:`, String(err).slice(0, 200))
        const { alertOwner } = await import('../safety/alerts.ts')
        await alertOwner('record-failed', `A message was delivered on ${kind} but could not be recorded after ${RECORD_WAITS_MS.length + 1} tries. A retry of its wake will not know it was sent.`, windows.HOUR)
        return
      }
      await new Promise((r) => setTimeout(r, RECORD_WAITS_MS[i]! * (1 + Math.random() * 0.5)))
    }
  }
}

/** Links that land on the app, always the public address (never localhost). */
export function appLink(path: string): string {
  return `${config.publicUrl.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`
}

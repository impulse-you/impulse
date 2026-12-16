// Every inbound event from every channel comes through here, after the
// webhook route has checked its signature:
//
//   duplicate?  -> dropped
//   who is it?  -> identity by channel id, or WhatsApp BSUID; a known phone
//                  number is linked automatically; Telegram links by a
//                  /start token from the sign-up page; anyone else gets the
//                  sign-up link
//   then        -> the message is stored and the user's agent is woken with
//                  an event (a 👍 on an open question becomes an answer)
import { allow, ceilings, windows } from '../safety/limits.ts'
import { events, identities, messages, pendingQuestions, questions, seenEvents, users, type User } from '../db/repo.ts'
import { applyAnswer } from '../agent/answers.ts'
import { transcribe } from '../voice/speech.ts'
import { putObject } from '../storage/r2.ts'
import { extOf } from '../storage/keys.ts'
import { randomUUID } from 'node:crypto'
import { interpret, type SeenEvents } from './interpret.ts'
import { stillHeld } from '../held.ts'
import type { Attachment, Channel, Inbound } from './types.ts'
import { channels } from './channels.ts'
import { deliver } from './deliver.ts'
import { config } from '../config.ts'
import { newAccountsOpen } from '../web/admit.ts'
import { findLink, useLink } from '../agent/links.ts'
import { fetchWith } from '../http.ts'
import { instinctsIn } from '../import/chat.ts'

export interface InboundResult {
  userId?: string
  action: 'woke' | 'answered' | 'reset' | 'ignored' | 'stranger' | 'linked' | 'group' | 'call' | 'noted'
}

export interface InboundDeps {
  channel: (kind: Inbound['channel']) => Channel | undefined
  /** Hands group-chat events to the group agent (Phase 3). */
  group?: (e: Inbound) => Promise<void>
  /** Hands an arriving call to the voice bridge. */
  call?: (e: Inbound & { kind: 'call' }, user: User | undefined) => Promise<void>
  /** The reaction to put on a text the moment it arrives, or '' for none (see `glance`). */
  glance?: (user: User, said: string, before: string | undefined) => Promise<Glance>
  /** Turns a voice note's sound into words. Tests stand in for the speech model. */
  transcribe?: (data: Uint8Array, mime: string) => Promise<string>
  /**
   * Set when this runs as an inbound job (intake.ts). The event was marked seen when the job was stored, so it is
   * not checked for a duplicate again. `retry`: an earlier try may have stopped half way, so what it already kept
   * is not kept twice.
   */
  job?: { retry: boolean }
}

/** For an event that came as a job, whose duplicate check was made when it was stored. */
const ALREADY_CHECKED: SeenEvents = { firstTime: async () => true }

/** The reactions every chat app can show. */
const GLANCES = ['', '👀', '⏰', '✅', '👍', '👋', '🙏', '❤️', '🔑', '🎉', '😂'] as const
export const GLANCE_RULE = `You are the first glance a personal assistant gives a message from the person they work for, the moment it lands and before any reply is written. Choose the one reaction a thoughtful human assistant would tap on it at once, or none.

React when the message hands them something to act on or settles something:
- They ask for a new piece of work that takes doing (order, book, find, plan, look into, check, log in somewhere and do something there): the one emoji that pictures the thing itself. 🛒 for a cart or groceries, 🥗 for a meal or diet plan, ✈️ a flight, 🏨 a hotel, 🍽️ a table, 🎟️ tickets, 🚕 a ride, 💊 medicine, 📄 a document, 📦 a parcel, 🎁 a gift. 👀 when nothing pictures it.
- They add to or change work that is already under way (another item, a different site, "clear the cart and add only these"): the emoji of what they changed it to, 🥥 for "tender coconut, not the packaged one". ✅ when nothing pictures it.
- ⏰ They ask for a reminder, or for something to happen at a set time.
- 👍 They send what they were asked for (a code, an address, a detail, a choice), or give a yes, an approval, a go-ahead.
- 👋 A hello that opens a conversation.
- 🔑 It is only about a login or a password itself (they saved one, changed one, ask you to forget one). A job that happens to need signing in is new work.
- 🙏 or ❤️ Thanks or praise.
- 🎉 Good news of theirs. 😂 A joke.

No reaction (an empty string) when a reaction would add nothing or could grate:
- A plain question that will simply be answered in a moment ("what's the weather?", "are you there?", "how long will it take?", "were you able to sign in?").
- A bare acknowledgement that ends an exchange ("ok", "fine", "hmm").
- Anything sad, worried, angry, impatient or critical, a complaint ("you're too slow", "I still haven't got it"), a correction of a mistake, bad news, health or money trouble: words are needed there, never an emoji.
- Anything you are unsure about.

Give two answers. reaction: your choice, exactly one emoji or an empty string. plain: the nearest one from the fixed list, for a chat app that cannot show the first (👀 for new work, ✅ for a change).

You are given what the assistant last said (it may be empty) and then their message.`

/** One emoji: a pictograph or a flag, with whatever joins and modifies it. */
const ONE_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*$/u

/** What to put on a message and what to fall back to where a chat app refuses it. Both are '' for no reaction. */
export type Glance = { reaction: string; plain: string }

/**
 * The instant reaction on a text: a quick look by the fast model, in about a second, so the person sees their
 * message was taken in long before the full reply or the work is ready (the main agent's own 👍 came 4 to 25
 * seconds later in a live run). Most questions get none: the reply itself is the answer. For new work it
 * pictures the thing asked for (🛒, 🥗), as Instinct does on the same messages.
 */
export async function glance(user: User, said: string, before: string | undefined): Promise<Glance> {
  if (process.env.IMPULSE_GLANCE === '0') return { reaction: '', plain: '' }
  const { decide } = await import('../agent/claude.ts')
  const out = await decide<{ reaction: string; plain: string }>({
    userId: user.id,
    purpose: 'glance',
    system: GLANCE_RULE,
    input: `The assistant last said: ${before ? before.slice(-400) : '(nothing yet)'}\n\nTheir message: ${said.slice(0, 600)}`,
    schema: { type: 'object', properties: { reaction: { type: 'string' }, plain: { type: 'string', enum: [...GLANCES] } }, required: ['reaction', 'plain'], additionalProperties: false },
  })
  return readGlance(out)
}

/** Keeps a glance to what can be sent: one emoji, with a plain one behind it. Anything else is no reaction. */
export function readGlance(out: { reaction?: unknown; plain?: unknown }): Glance {
  const plain = (GLANCES as readonly string[]).includes(String(out.plain ?? '')) ? String(out.plain ?? '') : ''
  const reaction = String(out.reaction ?? '').trim()
  if (!reaction) return { reaction: '', plain: '' }
  return ONE_EMOJI.test(reaction) && reaction.length <= 16 ? { reaction, plain: plain || '👀' } : { reaction: plain, plain }
}

export const liveDeps: InboundDeps = {
  channel: (k) => channels().get(k),
  group: async (e) => (await import('../groups/groups.ts')).handleGroupEvent(e),
  call: async (e, user) => (await import('../voice/wire.ts')).whatsappCall(e.callId, e.sdp, user),
  glance,
}

function bodyOf(e: Inbound): string | null {
  switch (e.kind) {
    case 'text': return e.text
    case 'reaction': return e.emoji
    case 'voice_note': return '[voice note]'
    case 'location': return `[location ${e.lat},${e.lon}]${e.label || e.address ? ` ${[e.label, e.address].filter(Boolean).join(', ')}` : ''}`
    default: return null
  }
}

async function findUser(e: Inbound): Promise<User | undefined> {
  const id = await identities.find(e.channel, e.from || undefined, e.bsuid)
  if (id) {
    // Keep the BSUID and the line the user writes to up to date.
    if ((e.bsuid && !id.bsuid) || (e.channel === 'imessage' && id.agentAddr !== e.threadId)) {
      await identities.upsert(id.userId, e.channel, id.externalId, { bsuid: e.bsuid, agentAddr: e.channel === 'imessage' ? e.threadId : undefined })
    }
    return users.byId(id.userId)
  }
  // A phone number that is an account's number: link this channel to it.
  if (e.from.startsWith('+') && (e.channel === 'whatsapp' || e.channel === 'sms' || e.channel === 'imessage')) {
    const u = await users.byPhone(e.from)
    if (u) {
      await identities.upsert(u.id, e.channel, e.from, { bsuid: e.bsuid, agentAddr: e.channel === 'imessage' ? e.threadId : undefined })
      return u
    }
  }
  return undefined
}

/**
 * Links a chat to an account with a one-time token: Telegram's "/start
 * <token>" from the channel step, or "Connect <token>" sent from another
 * WhatsApp number on the connect-WhatsApp page (R1.11).
 */
/** The one-time code a linking message carries, if it is one. */
function linkCode(e: Inbound): string | undefined {
  if (e.kind !== 'text') return undefined
  const m = e.channel === 'telegram' ? e.text.match(/^\/start\s+(\S+)/) : e.text.trim().match(/\bconnect(?:\s+me)?:?\s+([\w-]{20,})\s*$/i)
  return m?.[1]
}

/** Whether a link is one for connecting this event's channel. */
const linksChannel = (link: Awaited<ReturnType<typeof findLink>>, e: Inbound) =>
  !!link && ((e.channel === 'telegram' && link.purpose === 'connect_telegram') || (link.purpose === 'connect_channel' && (link.meta as { channel?: string }).channel === e.channel))

/** On a second try: whether this message is the one that linked its chat to this person on the first. */
async function linkedBefore(e: Inbound, user: User): Promise<boolean> {
  const code = linkCode(e)
  const link = code ? await findLink(code) : undefined
  return !!link?.usedAt && link.userId === user.id && linksChannel(link, e)
}

async function linkByToken(e: Inbound): Promise<User | undefined> {
  const code = linkCode(e)
  if (!code) return undefined
  const link = await findLink(code)
  if (!linksChannel(link, e) || !(await useLink(code))) return undefined
  await identities.upsert(link!.userId, e.channel, e.from || `bsuid:${e.bsuid}`, { bsuid: e.bsuid, agentAddr: e.channel === 'imessage' ? e.threadId : undefined })
  return users.byId(link!.userId)
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr', 'audio/webm': 'webm', 'audio/wav': 'wav', 'audio/x-caf': 'caf', 'video/mp4': 'mp4', 'text/csv': 'csv' }

/** Copies inbound attachments into our storage, so the agent and tasks can open them (R2.11). */
export async function keepAttachments(userId: string, list: Attachment[], deps: InboundDeps, channel: Inbound['channel']): Promise<Attachment[]> {
  const ch = deps.channel(channel) as (Channel & { media?: (ref: string) => Promise<{ data: Uint8Array; mime: string }> }) | undefined
  const out: Attachment[] = []
  for (const a of list.slice(0, 10)) {
    // A file put in the app's chat was uploaded straight into this person's folder: it is kept already.
    if (channel === 'app' && a.url.startsWith(`r2:inbound/${userId}/`)) {
      out.push(a)
      continue
    }
    try {
      const got = ch?.media ? await ch.media(a.url) : await fetchWith('media', a.url).then(async (r) => {
        // A refused download (a link that expired) is an error page, not the file: the link is left as it came.
        if (!r.ok) throw new Error(`attachment download ${r.status}`)
        if (Number(r.headers.get('content-length') ?? 0) > ceilings.attachmentMb() * 1024 * 1024) throw new Error('attachment too large')
        return { data: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get('content-type') ?? a.mime }
      })
      // Very large files are not kept: they would fill storage and memory.
      if (got.data.length > ceilings.attachmentMb() * 1024 * 1024) throw new Error(`attachment too large (${Math.round(got.data.length / 1048576)} MB)`)
      const mime = (got.mime || a.mime).split(';')[0]!
      // The extension is the sender's choice: letters and digits only, never what a shell would run (storage/keys.ts).
      const key = `inbound/${userId}/${randomUUID()}.${EXT[mime] ?? extOf(a.name)}`
      await putObject(key, got.data, mime)
      out.push({ url: `r2:${key}`, mime, ...(a.name ? { name: a.name } : {}) })
    } catch (err) {
      console.warn('[attachment]', String(err).slice(0, 160))
      out.push(a)
    }
  }
  return out
}

/** A voice note's sound, fetched once: it is transcribed and it is kept. */
async function noteSound(e: Inbound & { kind: 'voice_note' }, deps: InboundDeps): Promise<{ data: Uint8Array; mime: string }> {
  const ch = deps.channel(e.channel) as (Channel & { media?: (ref: string) => Promise<{ data: Uint8Array; mime: string }> }) | undefined
  const media = ch?.media ? await ch.media(e.audio.url) : await fetchWith('media', e.audio.url).then(async (r) => {
    // A refused download is an error page: it must not be put into words or kept as the voice note.
    if (!r.ok) throw new Error(`voice note download ${r.status}`)
    return { data: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get('content-type') ?? e.audio.mime }
  })
  return { data: media.data, mime: media.mime || e.audio.mime }
}

/**
 * Keeps a voice note's sound in our own storage and says where. The provider's own reference stops working
 * (WhatsApp's after about 30 days), and then only the words would be left. If it cannot be kept, the
 * reference it came with is returned, as before.
 */
export async function keepSound(userId: string, sound: { data: Uint8Array; mime: string }, came: Attachment): Promise<Attachment> {
  // Recorded in the app: uploaded straight into their folder already.
  if (came.url.startsWith(`r2:inbound/${userId}/`)) return came
  try {
    if (!sound.data.length) throw new Error('empty')
    if (sound.data.length > ceilings.attachmentMb() * 1024 * 1024) throw new Error(`too large (${Math.round(sound.data.length / 1048576)} MB)`)
    const mime = sound.mime.split(';')[0]!.trim()
    const key = `inbound/${userId}/${randomUUID()}.${EXT[mime] ?? 'bin'}`
    await putObject(key, sound.data, mime)
    return { url: `r2:${key}`, mime }
  } catch (err) {
    console.warn('[voice] sound not kept:', String(err).slice(0, 160))
    return came
  }
}

export async function handleInbound(e: Inbound, deps: InboundDeps = liveDeps): Promise<InboundResult> {
  const seen = deps.job ? ALREADY_CHECKED : seenEvents
  if (e.groupId) {
    if (!(await seen.firstTime(`${e.channel}:${e.id}`))) return { action: 'ignored' }
    await stillHeld()
    await deps.group?.(e)
    return { action: 'group' }
  }
  if (e.kind === 'identity_changed') {
    if (e.previousBsuid && e.bsuid) await identities.relinkBsuid('whatsapp', e.previousBsuid, e.bsuid)
    if (e.newFrom && e.bsuid) await identities.renumber('whatsapp', e.bsuid, e.newFrom)
    return { action: 'ignored' }
  }
  let user = await findUser(e)
  let linked = false
  if (!user) {
    user = await linkByToken(e)
    linked = !!user
  } else if (deps.job?.retry) linked = await linkedBefore(e, user)
  if (e.kind === 'call') {
    await deps.call?.(e, user)
    return { ...(user ? { userId: user.id } : {}), action: 'call' }
  }
  if (!user) {
    if (!(await seen.firstTime(`${e.channel}:${e.id}`))) return { action: 'ignored' }
    const ch = deps.channel(e.channel)
    // A stranger gets the pointer to sign-up once a day, however much they write: replies cost money on SMS.
    if (ch && e.kind === 'text' && (await allow(`stranger:${e.channel}:${e.from || e.bsuid}`, 1, windows.DAY)) && (await allow('stranger:all', ceilings.strangerRepliesPerDay(), windows.DAY))) {
      // A stranger: point them to sign-up (R1.5). No other reply.
      const next = newAccountsOpen() ? `To get started, sign up at ${config.publicUrl}/start` : "We're not taking new sign-ups right now. Please check back soon."
      await deliver(ch, e.threadId, { kind: 'text', text: `Hi! I'm Impulse, a personal assistant you text. ${next}` })
    }
    return { action: 'stranger' }
  }
  if (linked) {
    // Said once for each linking message, even when its job runs again after its first try said it.
    if (!(await seenEvents.firstTime(`linked:${e.channel}:${e.id}`))) return { userId: user.id, action: 'linked' }
    const ch = deps.channel(e.channel)
    if (ch) await deliver(ch, e.threadId, { kind: 'text', text: "You're connected. Text me here any time." })
    // The person has written to Impulse: Settings stops offering "Say hi to Impulse", which asks for this message.
    // Noted before the wake, so the wake also releases news held until they wrote (turn.ts).
    await users.touch(user.id, 'user')
    await events.add(user.id, 'connection', { channel: e.channel })
    return { userId: user.id, action: 'linked' }
  }

  // A Book button on a hotel guide opens Telegram with only a code: it becomes the words the other apps type.
  if (e.channel === 'telegram' && e.kind === 'text' && e.text.startsWith('/start g')) {
    const said = await (await import('../pages/pages.ts')).bookingSaid(user.id, e.text).catch(() => undefined)
    if (said) e = { ...e, text: said }
  }
  let intent = await interpret(e, { questions: pendingQuestions, seen }, user.id)
  if (intent.type === 'ignore') return { userId: user.id, action: 'ignored' }
  // A 👍 whose first try answered its question finds the question answered now: it is still that answer, applied
  // once already, and not a stray reaction for the agent to read.
  if (deps.job?.retry && intent.type === 'message' && e.kind === 'reaction') {
    const answered = await questions.answeredBy(user.id, e.target, e.id)
    if (answered && answered.answer !== null) intent = { type: 'answer', questionId: answered.id, yes: answered.answer, event: e }
  }
  // A second try of a job that stopped half way: what the first kept is not kept again. When it went as far as
  // telling the agent, all that is left is to make sure the agent is woken.
  const kept = deps.job?.retry ? await messages.byProviderIdFor(user.id, e.id) : undefined
  if (kept) {
    const told = await events.forProvider(user.id, e.id)
    if (told) {
      if (!told.consumedAt) await events.wake(user.id)
      return { userId: user.id, action: 'woke' }
    }
  }
  // A voice note or a file gets a reaction at once (🎧, 👀), before it is transcribed or read, so they know it
  // landed while Impulse works on it. Plain messages get none: the reply itself is the answer.
  const ack = e.kind === 'voice_note' ? '🎧' : e.kind === 'text' && e.attachments?.length ? '👀' : undefined
  // It answers the message that has just arrived, in its own chat, so it goes straight to the channel.
  const ackCh = ack && user.status === 'active' ? deps.channel(e.channel) : undefined
  // Sent now, and noted on the message only if it landed (it runs alongside the transcription below).
  const acked: Promise<boolean> = ack && ackCh
    ? ackCh.send(e.threadId, { kind: 'reaction', emoji: ack, target: e.id }).then(() => true, (err) => (console.warn('[inbound] reaction', String(err).slice(0, 160)), false))
    : Promise.resolve(false)
  if (e.kind === 'text' && e.attachments?.length) e = { ...e, attachments: await keepAttachments(user.id, e.attachments, deps, e.channel) }
  // An Instinct export sent here starts the same import as one uploaded in Settings, once admitted (import/chat.ts).
  if (e.kind === 'text' && e.attachments?.length && user.status === 'active') e = { ...e, attachments: await instinctsIn(user, e.attachments) }
  // Voice notes are transcribed before the agent sees them (R2.5).
  let transcript: string | undefined
  if (e.kind === 'voice_note') {
    const note = e
    const sound = await noteSound(note, deps).catch((err) => (console.warn('[voice]', String(err).slice(0, 200)), undefined))
    if (sound) {
      const words = deps.transcribe ?? (async (data: Uint8Array, mime: string) => (await transcribe(data, mime)).text)
      const [said, kept] = await Promise.all([
        words(sound.data, sound.mime).catch((err) => (console.warn('[voice]', String(err).slice(0, 200)), undefined)),
        keepSound(user.id, sound, note.audio),
      ])
      transcript = said
      e = { ...note, audio: kept }
    }
  }
  // A worker that stalled mid-job (a download that hung) and lost the job to another keeps nothing more: the other
  // one keeps the message and tells the agent (held.ts). Outside a job this asks nothing.
  await stillHeld()
  if (!kept) await messages.add({
    userId: user.id, groupId: null, channel: e.channel, direction: 'in', providerId: e.id,
    replyTo: e.kind === 'text' || e.kind === 'voice_note' ? (e.replyTo ?? null) : null, kind: e.kind, body: transcript ? `[voice note] ${transcript}` : bodyOf(e),
    meta: {
      ...(e.kind === 'text' && e.attachments?.length ? { attachments: e.attachments } : {}),
      ...(e.kind === 'voice_note' ? { audio: e.audio } : {}),
      ...(e.kind === 'location' ? { lat: e.lat, lon: e.lon, ...(e.label ? { label: e.label } : {}), ...(e.address ? { address: e.address } : {}) } : {}),
      ...(e.forwarded ? { forwarded: true } : {}),
      ...(e.kind === 'text' && e.noCard ? { preview: 'none' } : {}),
      // What a reaction was put on, so the chat can show it on that message.
      ...(e.kind === 'reaction' ? { target: e.target } : {}),
      ...(e.profileName ? { profileName: e.profileName } : {}),
      ...(e.service ? { service: e.service } : {}),
      ...((await acked) ? { ack } : {}),
      threadId: e.threadId,
    },
    taskId: null,
    topicId: e.topic ?? null,
  })
  // A text gets its reaction at first glance, without waiting for the reply to be thought through. It is
  // noted on the message once it has landed, so nothing later replaces it or counts the message as unseen.
  if (!kept && e.kind === 'text' && !e.attachments?.length && e.text.trim() && user.status === 'active' && deps.glance) {
    const to = deps.channel(e.channel)
    const { id: providerId, threadId, text: said } = e
    const before = (await messages.recent(user.id, 4)).filter((m) => m.direction === 'out' && m.kind === 'text').at(-1)?.body ?? undefined
    if (to) void deps.glance(user, said, before).then(async (g) => {
      // The decision is kept even when it is "none", so nothing later puts a reaction on a message that was
      // looked at and found to call for words.
      await messages.glanced(user!.id, providerId, g.reaction)
      if (!g.reaction) return
      // A chat app may refuse an emoji outside its own set (Telegram does): the plain one goes instead.
      const put = async (emoji: string) => { await to.send(threadId, { kind: 'reaction', emoji, target: providerId }); await messages.ack(user!.id, providerId, emoji) }
      await put(g.reaction).catch((err) => { if (!g.plain || g.plain === g.reaction) throw err; return put(g.plain) })
    }).catch((err) => console.warn('[inbound] glance', String(err).slice(0, 160)))
  }
  // A place the phone sent on its own (an arrive or leave automation, a live location moving on) is kept and
  // checked against their place watches, and that is all. It is not the person writing, so it neither counts as
  // their last word nor wakes their Impulse to answer it: a watch that fires wakes it.
  if (e.kind === 'location' && e.auto) {
    await (await import('../place/places.ts')).onLocation(user.id, { lat: e.lat, lon: e.lon }, e.auto)
    return { userId: user.id, action: 'noted' }
  }
  await stillHeld()
  await users.touch(user.id, 'user')
  if (e.kind === 'location') await (await import('../place/places.ts')).onLocation(user.id, { lat: e.lat, lon: e.lon })
  if (e.profileName && !user.name) await users.update(user.id, { name: e.profileName })
  // Typing indicator while the agent thinks.
  const ch = deps.channel(e.channel) as (Channel & { typing?: (id: string) => Promise<void> }) | undefined
  if (ch?.typing) void ch.typing(e.channel === 'whatsapp' ? e.id : e.threadId).catch((err) => console.warn('[inbound] typing', String(err).slice(0, 160)))

  if (intent.type === 'answer') {
    const { resumed, kind } = await applyAnswer(intent.questionId, intent.yes, e.id)
    await events.add(user.id, 'answer', { questionId: intent.questionId, yes: intent.yes, channel: e.channel, providerId: e.id, taskResumed: resumed, ...(kind ? { kind } : {}) })
    return { userId: user.id, action: 'answered' }
  }
  if (intent.type === 'reset') {
    await events.add(user.id, 'reset', { channel: e.channel, providerId: e.id })
    return { userId: user.id, action: 'reset' }
  }
  // A pick for a choice Impulse asked (agent/choice.ts): WhatsApp's list, or its number, its name or "not yet" in a
  // reply to the choice itself.
  if (e.kind === 'text' && !e.attachments?.length) {
    const { answerChoice, choiceAnswered } = await import('../agent/choice.ts')
    const picked = await choiceAnswered(user.id, e.text, { ...(e.replyTo ? { replyTo: e.replyTo } : {}), ...(e.pick ? { pick: e.pick } : {}) })
    if (picked && (await answerChoice(user.id, picked.id, picked.pick, e.id))) return { userId: user.id, action: 'answered' }
  }
  await events.add(user.id, 'message', {
    channel: e.channel,
    providerId: e.id,
    kind: e.kind,
    text: bodyOf(e),
    ...(e.service ? { service: e.service } : {}),
    // The thread it was sent in, so the answer goes there too (turn.ts).
    ...(e.topic ? { topic: e.topic } : {}),
    ...((e.kind === 'text' || e.kind === 'voice_note') && e.replyTo ? { replyTo: e.replyTo } : {}),
    ...(e.kind === 'text' && e.attachments?.length ? { attachments: e.attachments } : {}),
    ...((await acked) ? { ack } : {}),
    ...(e.kind === 'voice_note' ? { audio: e.audio, ...(transcript ? { transcript } : {}) } : {}),
    ...(e.kind === 'location' ? { lat: e.lat, lon: e.lon, ...(e.label ? { label: e.label } : {}), ...(e.address ? { address: e.address } : {}) } : {}),
      ...(e.forwarded ? { forwarded: true } : {}),
    ...(e.kind === 'reaction' ? { target: e.target } : {}),
  }, { at: new Date(Date.now() + debounceMs()) })
  return { userId: user.id, action: 'woke' }
}

/**
 * People often send a thought as two or three quick messages. The wake waits
 * a moment so they are read and answered together, once.
 */
function debounceMs(): number {
  const n = Number(process.env.IMPULSE_DEBOUNCE_MS ?? 1000)
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10_000) : 0
}

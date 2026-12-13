// Fits a reply to what the channel can carry. The agent writes one reply;
// SMS cannot show a reaction or play a voice note, so those degrade to text
// rather than vanish.
import type { Attachment, Capabilities, Channel, Outbound } from './types.ts'
import { stillHeld } from '../held.ts'
import { sendOk, sendRefused } from '../metrics.ts'

export function fit(message: Outbound, channel: Pick<Channel, 'capabilities'>): Outbound {
  const c = channel.capabilities
  switch (message.kind) {
    case 'reaction':
      return c.reactions ? message : { kind: 'text', text: message.emoji }
    case 'voice_note':
      return c.voiceNotes ? message : { kind: 'text', text: message.transcript }
    case 'contact_card':
      return message
    case 'text': {
      const out: Outbound = { kind: 'text', text: message.text }
      if (message.replyTo && c.threadedReplies) out.replyTo = message.replyTo
      if (message.effect && c.effects) out.effect = message.effect
      // Options to pick from: a channel with a list of its own draws them; the rest send the words, which number them.
      if (message.choices && !message.attachments?.length) out.choices = message.choices
      if (message.attachments?.length) {
        if (c.attachments) out.attachments = message.attachments
        else out.text = [message.text, ...message.attachments.map((a) => a.url)].filter(Boolean).join('\n')
      }
      return out
    }
  }
}

/**
 * Whether a voice note's sound plays on a channel as a voice note: in the format the channel takes (voiceFormat) and
 * within its size. A note made for one channel can end up on another (that one refused it, or the person's 24
 * hours there ran out); an OGG note is no voice memo on iMessage. A channel that plays no voice notes takes the
 * words (fit), and a sound Impulse did not make, in a format it does not name, is left as it is.
 */
export function fitsVoice(audio: Attachment, c: Capabilities): boolean {
  if (!c.voiceNotes) return true
  const format = /ogg|opus/i.test(audio.mime) ? 'ogg' : /mpeg|mp3/i.test(audio.mime) ? 'mp3' : undefined
  if (format && c.voiceFormat && format !== c.voiceFormat) return false
  return !(c.maxVoiceBytes && audio.size && audio.size > c.maxVoiceBytes)
}

/**
 * Cuts a text too long for one message into parts of at most `max` characters, in order. It cuts between
 * paragraphs where it can, else between sentences, taking the last such place that still fills at least half a
 * part, else at the last space. Only a run with no space in it (a long link) is cut where the limit falls.
 */
export function splitText(text: string, max: number): string[] {
  if (text.length <= max) return [text]
  const parts: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    // One character past the limit, so a space just after a full part still counts as a place to cut.
    const head = rest.slice(0, max + 1)
    const last = (re: RegExp, end: (m: RegExpMatchArray) => number, least: number) => {
      let at = 0
      for (const m of head.matchAll(re)) if (end(m) <= max) at = end(m)
      return at >= least ? at : 0
    }
    // A sentence ends at a full stop, question or exclamation mark, the Devanagari danda (।), or a Chinese or
    // Japanese full stop, which needs no space after it.
    let at = last(/\n[ \t]*\n/g, (m) => m.index!, max / 2) || last(/[.!?…।]["'”’)\]]*(?=\s)|[。！？]["'”’」』)\]]*/g, (m) => m.index! + m[0].length, max / 2) || last(/\s/g, (m) => m.index!, 1) || max
    // A hard cut never falls between the two halves of an emoji or another character outside the basic set.
    if (at === max && /[\uD800-\uDBFF]/.test(rest[at - 1]!)) at--
    parts.push(rest.slice(0, at).trimEnd())
    rest = rest.slice(at).trimStart()
  }
  if (rest) parts.push(rest)
  return parts
}

/**
 * A fitted message as the messages the channel takes one at a time: a text longer than the channel's limit as
 * several, words an audio file cannot carry as a text of their own just before it, and words too long for a
 * file's caption as text after the file, so none of them is cut. Only the first part answers a message or
 * carries an effect.
 */
export function parts(m: Outbound, c: Capabilities): Outbound[] {
  if (m.kind !== 'text') return [m]
  const opening = { ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.effect ? { effect: m.effect } : {}) }
  const texts = (first: boolean): Outbound[] => splitText(m.text, c.maxText ?? Infinity).map((text, i) => ({ kind: 'text', text, ...(first && i === 0 ? opening : {}) }))
  const files = m.attachments?.length ? m.attachments : undefined
  if (!files) {
    // The options go with the last part, so the list comes after all the words that lead to it.
    const all = texts(true)
    const last = all.at(-1)
    if (m.choices && last?.kind === 'text') last.choices = m.choices
    return all
  }
  if (m.text && c.captionlessAudio && files[0]!.mime.startsWith('audio/')) return [...texts(true), { kind: 'text', text: '', attachments: files }]
  if (m.text.length > (c.maxCaption ?? Infinity)) return [{ kind: 'text', text: '', attachments: files, ...opening }, ...texts(false)]
  return [m]
}

/** Waits between tries when a channel says we are sending too fast. Tests shorten it. */
export const pacing = { waitsMs: [1000, 3000, 9000] }

/** Whether a channel refused a message for sending too fast, as each provider words it. */
export const tooFast = (err: unknown): boolean => /\s429:|\(#130429\)|\(#131056\)|too many requests/i.test(String(err instanceof Error ? err.message : err))

/**
 * The code a provider gave for refusing a message, as our adapters write it: the provider's own ("(#131042)"),
 * else the HTTP status ("Linq POST /chats 422:"), else "unknown".
 */
export const errorCode = (why: string): string => why.match(/\(#(\d+)\)/)?.[1] ?? why.match(/\s(\d{3}):/)?.[1] ?? 'unknown'

/**
 * Sends one message, in as many parts as the channel needs (see parts()). When the channel refuses a part for
 * sending too fast (WhatsApp's per-number throughput or per-person pacing, Telegram's flood limit, an HTTP 429),
 * it waits and tries that part again, using the channel's own "retry after" when it gives one, up to three more
 * times. The parts already sent are never sent again. Any other error is passed straight back.
 */
export async function deliver(channel: Channel, threadId: string, message: Outbound): Promise<{ messageId: string }> {
  let words = ''
  let last = ''
  for (const part of parts(fit(message, channel), channel.capabilities)) {
    last = (await sendPart(channel, threadId, part)).messageId
    if (part.kind === 'text' && part.text) words = last
  }
  // The id of the last part with words: a yes/no question ends the words, and a 👍 there answers it.
  return { messageId: words || last }
}

async function sendPart(channel: Channel, threadId: string, part: Outbound): Promise<{ messageId: string }> {
  for (let i = 0; ; i++) {
    // A job that another worker has taken over sends nothing more: that worker sends it (held.ts).
    await stillHeld()
    try {
      return sendOk(channel.kind, await channel.send(threadId, part))
    } catch (err) {
      const text = String(err instanceof Error ? err.message : err)
      if (!tooFast(err) || i >= pacing.waitsMs.length) throw sendRefused(channel.kind, errorCode(text), err)
      const said = Number(text.match(/retry after (\d+)/i)?.[1])
      await new Promise((r) => setTimeout(r, Number.isFinite(said) && said > 0 ? Math.min(said * 1000, 30_000) : pacing.waitsMs[i]))
    }
  }
}

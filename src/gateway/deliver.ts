// Fits a reply to what the channel can carry. The agent writes one reply;
// SMS cannot show a reaction or play a voice note, so those degrade to text
// rather than vanish.
import type { Channel, Outbound } from './types.ts'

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
      if (message.attachments?.length) {
        if (c.attachments) out.attachments = message.attachments
        else out.text = [message.text, ...message.attachments.map((a) => a.url)].filter(Boolean).join('\n')
      }
      return out
    }
  }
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
    let at = last(/\n[ \t]*\n/g, (m) => m.index!, max / 2) || last(/[.!?…]["'”’)\]]*(?=\s)/g, (m) => m.index! + m[0].length, max / 2) || last(/\s/g, (m) => m.index!, 1) || max
    // A hard cut never falls between the two halves of an emoji or another character outside the basic set.
    if (at === max && /[\uD800-\uDBFF]/.test(rest[at - 1]!)) at--
    parts.push(rest.slice(0, at).trimEnd())
    rest = rest.slice(at).trimStart()
  }
  if (rest) parts.push(rest)
  return parts
}

/** Waits between tries when a channel says we are sending too fast. Tests shorten it. */
export const pacing = { waitsMs: [1000, 3000, 9000] }

/**
 * Sends one message. When the channel refuses for sending too fast (WhatsApp's per-number throughput or
 * per-person pacing, Telegram's flood limit, an HTTP 429), it waits and tries again, using the channel's own
 * "retry after" when it gives one, up to three more times. Any other error is passed straight back.
 */
export async function deliver(channel: Channel, threadId: string, message: Outbound): Promise<{ messageId: string }> {
  const fitted = fit(message, channel)
  for (let i = 0; ; i++) {
    try {
      return await channel.send(threadId, fitted)
    } catch (err) {
      const text = String(err instanceof Error ? err.message : err)
      const tooFast = /\s429:|\(#130429\)|\(#131056\)|too many requests/i.test(text)
      if (!tooFast || i >= pacing.waitsMs.length) throw err
      const said = Number(text.match(/retry after (\d+)/i)?.[1])
      await new Promise((r) => setTimeout(r, Number.isFinite(said) && said > 0 ? Math.min(said * 1000, 30_000) : pacing.waitsMs[i]))
    }
  }
}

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

export async function deliver(channel: Channel, threadId: string, message: Outbound): Promise<{ messageId: string }> {
  return channel.send(threadId, fit(message, channel))
}

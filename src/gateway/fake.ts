// A channel with no provider behind it, for scripted conversations in tests
// and the nightly scenario suite. It records what was sent and mints inbound
// events the way a real adapter would.
import { CAPABILITIES, type Capabilities, type Channel, type ChannelKind, type Inbound, type Outbound } from './types.ts'

export class FakeChannel implements Channel {
  readonly kind: ChannelKind
  readonly capabilities: Capabilities
  readonly sent: Array<{ threadId: string; messageId: string; message: Outbound }> = []
  private n = 0

  constructor(kind: ChannelKind = 'imessage') {
    this.kind = kind
    this.capabilities = CAPABILITIES[kind]
  }

  /** Addresses that can get iMessage, for reachable(). */
  readonly reachable = new Set<string>()
  /** Chats opened to an address with a first text, as open() does. */
  readonly opened: Array<{ handle: string; text: string }> = []

  async canReach(address: string): Promise<boolean> {
    return this.reachable.has(address)
  }

  async open(handle: string, text: string) {
    this.opened.push({ handle, text })
    return { chatId: `chat-${handle}`, messageId: `out-${++this.n}`, from: '' }
  }

  async send(threadId: string, message: Outbound) {
    const messageId = `out-${++this.n}`
    this.sent.push({ threadId, messageId, message })
    return { messageId }
  }

  /** The text of everything sent to a thread, in order. */
  transcript(threadId: string): string[] {
    return this.sent
      .filter((s) => s.threadId === threadId)
      .map((s) => {
        const m = s.message
        if (m.kind === 'text') return m.text
        if (m.kind === 'reaction') return m.emoji
        if (m.kind === 'voice_note') return `[voice] ${m.transcript}`
        return '[contact card]'
      })
  }

  private base(from: string, threadId?: string) {
    return { id: `in-${++this.n}`, channel: this.kind, from, threadId: threadId ?? `${this.kind}:${from}`, at: new Date() }
  }
  text(from: string, text: string, opts: { threadId?: string; groupId?: string } = {}): Inbound {
    return { ...this.base(from, opts.threadId), kind: 'text', text, ...(opts.groupId ? { groupId: opts.groupId } : {}) }
  }
  reaction(from: string, emoji: string, target: string, threadId?: string): Inbound {
    return { ...this.base(from, threadId), kind: 'reaction', emoji, target }
  }
  joined(member: string, groupId: string): Inbound {
    return { ...this.base(member, `group:${groupId}`), kind: 'member_joined', member, groupId }
  }
}

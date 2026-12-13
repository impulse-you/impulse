// One shape for every channel. An adapter (iMessage line, WhatsApp, SMS,
// email) turns its provider's webhooks into Inbound events and sends Outbound
// ones; nothing above the gateway knows which channel it is talking to,
// except through `capabilities`. `app` is Impulse's own Chat screen: no
// provider, the messages are only stored and, when nobody is looking, pushed.

export type ChannelKind = 'imessage' | 'whatsapp' | 'sms' | 'telegram' | 'email' | 'app'

export interface Attachment {
  url: string
  mime: string
  name?: string
  /** An Instinct data export, its import started (import/chat.ts): the agent acknowledges it rather than opening it. */
  instinct?: true
  /** A voice note's length in seconds, and its size in bytes, when they are known. */
  seconds?: number
  size?: number
}

interface InboundBase {
  /** The provider's id for this event; used to drop duplicates. */
  id: string
  channel: ChannelKind
  /**
   * Sender's id on the channel: E.164 number (iMessage, SMS, WhatsApp), Telegram
   * chat id, email address, or the account's own id (the app). Empty on WhatsApp when the user has a username
   * and Meta withholds the number; then `bsuid` identifies them.
   */
  from: string
  /** WhatsApp business-scoped user id (always sent by Meta). */
  bsuid?: string
  /** The sender's display name, when the channel shares it. */
  profileName?: string
  /** The thread it was sent in, in the person's own chat in the Impulse app (chat/topics.ts). */
  topic?: string
  /**
   * On Impulse's text line (channel `imessage`, through Linq): how this text came. An iPhone sends iMessage, every
   * other phone SMS or RCS. Kept with the message, so the line is not called iMessage to someone on Android.
   */
  service?: 'iMessage' | 'SMS' | 'RCS'
  /** Which of Impulse's lines/numbers/bots/addresses the message was sent to. */
  to?: string
  /** The conversation. One per user per channel, or one per group chat. */
  threadId: string
  /** Set when the thread is a group chat. */
  groupId?: string
  /** Passed on from another chat in the Impulse app (its Forward). */
  forwarded?: boolean
  at: Date
}

export type Inbound =
  /** noCard: the person took the link card off before sending it (the Impulse app), so the message keeps none. */
  | (InboundBase & { kind: 'text'; text: string; replyTo?: string; attachments?: Attachment[]; noCard?: boolean; /** The id of the option picked from a channel's own list or buttons (a choice's `<question>:<n>`). */ pick?: string })
  | (InboundBase & { kind: 'reaction'; emoji: string; target: string })
  | (InboundBase & { kind: 'voice_note'; audio: Attachment; replyTo?: string })
  /**
   * A place, with its name and address when the person picked it on a map (the Impulse app). auto: sent by the
   * phone on its own rather than by the person (an iPhone arrive or leave automation, a live location moving on).
   * It is kept and checked against place watches, and wakes no one by itself.
   */
  | (InboundBase & { kind: 'location'; lat: number; lon: number; label?: string; address?: string; auto?: 'arrive' | 'leave' | 'update' })
  | (InboundBase & { kind: 'member_joined'; member: string })
  /** WhatsApp: the user changed number, so their BSUID changed too. */
  | (InboundBase & { kind: 'identity_changed'; previousBsuid?: string; newFrom?: string })
  /** A call arriving (WhatsApp calling or the phone number). */
  | (InboundBase & { kind: 'call'; callId: string; sdp?: string })

export type Outbound =
  /** topic: the thread of the person's own chat it is in, in the Impulse app only, so its notification opens it. */
  | { kind: 'text'; text: string; replyTo?: string; attachments?: Attachment[]; effect?: 'confetti' | 'loud'; topic?: string; choices?: Choices }
  | { kind: 'reaction'; emoji: string; target: string }
  | { kind: 'voice_note'; audio: Attachment; transcript: string; topic?: string }
  /** iMessage: share Impulse's contact card. Elsewhere it degrades to nothing. */
  | { kind: 'contact_card' }

/**
 * A few options to pick from (agent/choice.ts). WhatsApp shows them as its own list; every other channel sends the
 * message's text, which numbers them. The reply is the option's title, or its number.
 */
export interface Choices { prompt: string; options: Array<{ id: string; title: string; description?: string }> }

export interface Capabilities {
  reactions: boolean
  threadedReplies: boolean
  effects: boolean
  voiceNotes: boolean
  attachments: boolean
  groups: boolean
  /** The most characters one message's text may have, and the words sent with a file. None given: no limit. */
  maxText?: number
  maxCaption?: number
  /** An audio file goes without words: WhatsApp's audio message has no caption. */
  captionlessAudio?: boolean
  /** The audio a voice note must be, and the largest file that still arrives as a voice note, in bytes. */
  voiceFormat?: 'ogg' | 'mp3'
  maxVoiceBytes?: number
}

export interface Channel {
  readonly kind: ChannelKind
  readonly capabilities: Capabilities
  /** Sends one message into a thread and returns the provider's message id. */
  send(threadId: string, message: Outbound): Promise<{ messageId: string }>
  /** Whether an address (a phone number or an email) can get messages on this channel. iMessage only. */
  canReach?(address: string): Promise<boolean>
  /** Opens a direct chat with an address by sending it a first text. iMessage only. */
  open?(handle: string, text: string): Promise<{ chatId: string; messageId: string; from: string }>
}

// The limits are each provider's documented ones: Linq's text part, WhatsApp's text body and media caption,
// Twilio's message Body (with or without a file), Telegram's sendMessage text and sendPhoto/sendDocument caption.
// Voice notes, as each provider documents them for a file given by its link, as ours are:
// - WhatsApp: OGG/Opus sent as a voice message, up to 16 MB (its limit for audio). Up to 512 KB (about a minute)
//   it shows a play button; past that, a download button first (developers.facebook.com, "Audio messages").
// - Telegram: OGG/Opus, uploaded, which stays a voice note up to 50 MB. Given as a link it would stay one only up to
//   1 MB (Bot API, "Sending files").
// - iMessage through Linq: MP3, which Linq turns into a real voice memo, up to 10 MB. Linq does not take OGG.
// - The app: MP3, which an iPhone plays in a page, with no limit of a provider.
export const CAPABILITIES: Record<ChannelKind, Capabilities> = {
  imessage: { reactions: true, threadedReplies: true, effects: true, voiceNotes: true, attachments: true, groups: true, maxText: 10_000, maxCaption: 10_000, voiceFormat: 'mp3', maxVoiceBytes: 10 * 1024 * 1024 },
  whatsapp: { reactions: true, threadedReplies: true, effects: false, voiceNotes: true, attachments: true, groups: false, maxText: 4096, maxCaption: 1024, captionlessAudio: true, voiceFormat: 'ogg', maxVoiceBytes: 16 * 1024 * 1024 },
  sms: { reactions: false, threadedReplies: false, effects: false, voiceNotes: false, attachments: true, groups: false, maxText: 1600, maxCaption: 1600 },
  telegram: { reactions: true, threadedReplies: true, effects: false, voiceNotes: true, attachments: true, groups: false, maxText: 4096, maxCaption: 1024, voiceFormat: 'ogg', maxVoiceBytes: 50 * 1024 * 1024 },
  email: { reactions: false, threadedReplies: true, effects: false, voiceNotes: false, attachments: true, groups: false },
  app: { reactions: true, threadedReplies: true, effects: false, voiceNotes: true, attachments: true, groups: true, voiceFormat: 'mp3' },
}

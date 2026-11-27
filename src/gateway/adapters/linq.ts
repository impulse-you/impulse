// iMessage through Linq (API v3). Inbound: Standard Webhooks events
// (message.received, reaction.added, participant.added). Outbound: messages
// into a chat, threaded replies, tapbacks, effects, voice memos, contact card,
// typing. A threadId is Linq's chat id; a new direct chat is opened with
// POST /v3/messages, letting Linq choose the line (its own rule).
import { CAPABILITIES, type Channel, type Inbound, type Outbound } from '../types.ts'

const API = 'https://api.linqapp.com/api/partner/v3'
type Json = Record<string, any>

const TAPBACK: Record<string, string> = { love: '❤️', like: '👍', dislike: '👎', laugh: '😂', emphasize: '‼️', question: '❓' }
const TO_TAPBACK: Record<string, string> = Object.fromEntries(Object.entries(TAPBACK).map(([k, v]) => [v, k]))

export function parseLinq(body: Json): Inbound[] {
  const d = body.data ?? {}
  const at = new Date(d.sent_at ?? body.created_at ?? Date.now())
  const chat = d.chat ?? {}
  const group = chat.is_group ? { groupId: String(chat.id) } : {}
  switch (body.event_type) {
    case 'message.received': {
      if (d.direction && d.direction !== 'inbound') return []
      const from = d.sender_handle?.handle ?? ''
      const parts: Json[] = d.parts ?? []
      const text = parts.filter((p) => p.type === 'text' || p.type === 'link').map((p) => p.value).join('\n')
      const attachments = parts.filter((p) => p.type === 'media').map((p) => ({ url: p.url, mime: p.mime_type ?? p.content_type ?? 'application/octet-stream', ...(p.filename ? { name: p.filename } : {}) }))
      const base = { id: String(d.id), channel: 'imessage' as const, from, to: chat.owner_handle?.handle, threadId: String(chat.id), at, ...group }
      const audio = attachments.find((a) => a.mime.startsWith('audio/'))
      const replyTo = d.reply_to?.message_id
      if (audio && !text) return [{ ...base, kind: 'voice_note', audio, ...(replyTo ? { replyTo: String(replyTo) } : {}) }]
      return [{ ...base, kind: 'text', text, ...(attachments.length ? { attachments } : {}), ...(replyTo ? { replyTo: String(replyTo) } : {}) }]
    }
    case 'reaction.added': {
      const emoji = d.custom_emoji ?? TAPBACK[d.type] ?? d.type
      return [{ id: `${body.event_id}`, channel: 'imessage', from: d.sender_handle?.handle ?? d.handle?.handle ?? '', threadId: String(chat.id ?? d.chat_id), at, kind: 'reaction', emoji, target: String(d.message_id), ...group }]
    }
    case 'participant.added':
      return [{ id: `${body.event_id}`, channel: 'imessage', from: d.handle?.handle ?? '', threadId: String(chat.id ?? d.chat_id), at, kind: 'member_joined', member: d.handle?.handle ?? '', groupId: String(chat.id ?? d.chat_id) }]
  }
  return []
}

export class LinqChannel implements Channel {
  readonly kind = 'imessage' as const
  readonly capabilities = CAPABILITIES.imessage
  private readonly f: typeof fetch
  private readonly key: string
  constructor(key: string, fetchImpl?: typeof fetch) {
    this.key = key
    this.f = fetchImpl ?? fetch
  }

  async call(method: string, path: string, body?: Json): Promise<Json> {
    const r = await this.f(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const text = await r.text()
    const data = text ? (JSON.parse(text) as Json) : {}
    if (!r.ok) throw new Error(`Linq ${method} ${path} ${r.status}: ${data.error?.message ?? data.message ?? text}`)
    return data
  }

  /** Opens (or reuses) a direct chat with a number; Linq picks the line. Returns the chat id. */
  async open(handle: string, text: string): Promise<{ chatId: string; messageId: string; from: string }> {
    const data = await this.call('POST', '/messages', { to: [handle], message: { parts: [{ type: 'text', value: text }] } })
    return { chatId: String(data.chat_id ?? data.chat?.id), messageId: String(data.message?.id ?? ''), from: data.from }
  }

  async send(threadId: string, m: Outbound): Promise<{ messageId: string }> {
    switch (m.kind) {
      case 'text': {
        const parts: Json[] = []
        if (m.text) parts.push({ type: 'text', value: m.text })
        for (const a of m.attachments ?? []) parts.push({ type: 'media', url: a.url })
        const message: Json = { parts }
        if (m.replyTo) message.reply_to = { message_id: m.replyTo }
        if (m.effect) message.effect = m.effect === 'confetti' ? { type: 'screen', name: 'confetti' } : { type: 'bubble', name: 'loud' }
        const data = await this.call('POST', `/chats/${threadId}/messages`, { message })
        return { messageId: String(data.message?.id ?? data.id ?? '') }
      }
      case 'reaction': {
        const type = TO_TAPBACK[m.emoji]
        await this.call('POST', `/messages/${m.target}/reactions`, type ? { operation: 'add', type } : { operation: 'add', type: 'custom', custom_emoji: m.emoji })
        return { messageId: '' }
      }
      case 'voice_note': {
        const data = await this.call('POST', `/chats/${threadId}/voicememo`, { voice_memo_url: m.audio.url })
        return { messageId: String(data.message?.id ?? data.id ?? '') }
      }
      case 'contact_card':
        await this.call('POST', `/chats/${threadId}/share_contact_card`)
        return { messageId: '' }
    }
  }

  async typing(chatId: string) {
    await this.call('POST', `/chats/${chatId}/typing`).catch(() => {})
  }

  /** Names a group chat and sets its photo (R11.1). */
  async nameGroup(chatId: string, name: string, iconUrl?: string) {
    await this.call('PUT', `/chats/${chatId}`, { display_name: name, ...(iconUrl ? { group_chat_icon: iconUrl } : {}) })
  }

  /** Subscribes the app to Linq's events; returns the signing secret (shown once). */
  async subscribe(targetUrl: string): Promise<string> {
    const data = await this.call('POST', '/webhook-subscriptions', {
      target_url: targetUrl,
      subscribed_events: ['message.received', 'reaction.added', 'participant.added', 'participant.removed', 'message.failed'],
    })
    return data.signing_secret
  }
}

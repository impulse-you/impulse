// Telegram bot. Inbound: updates (message, edited message, reactions).
// Outbound: sendMessage with reply_parameters, setMessageReaction, sendVoice,
// sendPhoto/sendDocument. A threadId is the chat id.
import { CAPABILITIES, type Channel, type Inbound, type Outbound } from '../types.ts'
import { readMedia } from '../../storage/media.ts'
import { timed, timeoutOf, type TimedFetch } from '../../http.ts'

type Json = Record<string, any>

export function parseTelegram(update: Json): Inbound[] {
  const m = update.message ?? update.edited_message
  if (m) {
    const chat = String(m.chat.id)
    const base = {
      // Each edit is its own event: the time of the edit tells a second edit from a repeat of the first.
      id: `${chat}:${m.message_id}${update.edited_message ? `:e${m.edit_date ?? ''}` : ''}`,
      channel: 'telegram' as const,
      from: chat,
      ...(m.from?.first_name ? { profileName: [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') } : {}),
      threadId: chat,
      at: new Date(m.date * 1000),
    }
    const replyTo = m.reply_to_message ? String(m.reply_to_message.message_id) : undefined
    if (m.voice) return [{ ...base, kind: 'voice_note', audio: { url: `tg-file:${m.voice.file_id}`, mime: m.voice.mime_type ?? 'audio/ogg' }, ...(replyTo ? { replyTo } : {}) }]
    // A live location moving on arrives as an edit of the first: sent by the phone, not by the person.
    if (m.location) return [{ ...base, kind: 'location', lat: m.location.latitude, lon: m.location.longitude, ...(update.edited_message ? { auto: 'update' as const } : {}) }]
    const attachments = [
      ...(m.photo?.length ? [{ url: `tg-file:${m.photo[m.photo.length - 1].file_id}`, mime: 'image/jpeg' }] : []),
      ...(m.document ? [{ url: `tg-file:${m.document.file_id}`, mime: m.document.mime_type ?? 'application/octet-stream', name: m.document.file_name }] : []),
      ...(m.audio ? [{ url: `tg-file:${m.audio.file_id}`, mime: m.audio.mime_type ?? 'audio/mpeg' }] : []),
      ...(m.video ? [{ url: `tg-file:${m.video.file_id}`, mime: m.video.mime_type ?? 'video/mp4' }] : []),
    ]
    return [{ ...base, kind: 'text', text: m.text ?? m.caption ?? '', ...(attachments.length ? { attachments } : {}), ...(replyTo ? { replyTo } : {}) }]
  }
  const r = update.message_reaction
  if (r) {
    const emoji = r.new_reaction?.[0]?.emoji
    if (!emoji) return []
    const chat = String(r.chat.id)
    return [{ id: `${chat}:r:${r.message_id}:${r.date}`, channel: 'telegram', from: chat, threadId: chat, at: new Date(r.date * 1000), kind: 'reaction', emoji, target: String(r.message_id) }]
  }
  return []
}

/** Telegram's own message number from an id we stored ("<chat>:<message>" for inbound, "<message>" for ours, an edit with ":e<time>" after it). */
export function telegramMessageId(id: string): number {
  return Number(String(id).split(':').filter((p) => !/^e\d*$/.test(p)).pop())
}

export class TelegramChannel implements Channel {
  readonly kind = 'telegram' as const
  readonly capabilities = CAPABILITIES.telegram
  private readonly f: TimedFetch
  private readonly token: string
  /** Reads a file we send by upload: our own from storage, any other fetched. */
  private readonly load: (url: string) => Promise<{ data: Uint8Array; mime: string }>
  constructor(token: string, fetchImpl?: typeof fetch, load?: (url: string) => Promise<{ data: Uint8Array; mime: string }>) {
    this.token = token
    this.f = timed('telegram', fetchImpl)
    this.load = load ?? ((url) => readMedia(url, this.f))
  }

  async call(method: string, body: Json): Promise<Json> {
    const r = await this.f(`https://api.telegram.org/bot${this.token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const data = (await r.json()) as Json
    if (!data.ok) throw new Error(`Telegram ${method}${data.error_code ? ` ${data.error_code}` : ''}: ${data.description}`)
    return data.result
  }

  /** The same with a file in the body, as multipart form data. */
  async upload(method: string, form: FormData): Promise<Json> {
    const r = await this.f(`https://api.telegram.org/bot${this.token}/${method}`, { method: 'POST', body: form })
    const data = (await r.json()) as Json
    if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`)
    return data.result
  }

  async send(threadId: string, m: Outbound): Promise<{ messageId: string }> {
    switch (m.kind) {
      case 'text': {
        const replyId = m.replyTo ? telegramMessageId(m.replyTo) : NaN
        const reply = Number.isFinite(replyId) ? { reply_parameters: { message_id: replyId, allow_sending_without_reply: true } } : {}
        if (m.attachments?.length) {
          const a = m.attachments[0]!
          const method = a.mime.startsWith('image/') ? 'sendPhoto' : 'sendDocument'
          const field = method === 'sendPhoto' ? 'photo' : 'document'
          const res = await this.call(method, { chat_id: threadId, [field]: a.url, caption: m.text, ...reply })
          return { messageId: String(res.message_id) }
        }
        const res = await this.call('sendMessage', { chat_id: threadId, text: m.text, link_preview_options: { is_disabled: false }, ...reply })
        return { messageId: String(res.message_id) }
      }
      case 'reaction':
        await this.call('setMessageReaction', { chat_id: threadId, message_id: telegramMessageId(m.target), reaction: [{ type: 'emoji', emoji: m.emoji }] })
        return { messageId: '' }
      case 'voice_note': {
        // Uploaded, not given as a link: Telegram keeps a voice note it fetches from a link only up to 1 MB and
        // turns a bigger one into a file, while an uploaded one stays a voice note up to 50 MB (Bot API, "Sending files").
        const { data } = await this.load(m.audio.url)
        const form = new FormData()
        form.set('chat_id', threadId)
        form.set('voice', new Blob([new Uint8Array(data)], { type: m.audio.mime }), /mpeg|mp3/.test(m.audio.mime) ? 'voice.mp3' : 'voice.ogg')
        if (m.audio.seconds) form.set('duration', String(Math.round(m.audio.seconds)))
        const res = await this.upload('sendVoice', form)
        return { messageId: String(res.message_id) }
      }
      case 'contact_card':
        return { messageId: '' }
    }
  }

  async typing(chatId: string) {
    await this.call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {})
  }

  async media(ref: string): Promise<{ data: Uint8Array; mime: string }> {
    const file = await this.call('getFile', { file_id: ref.replace(/^tg-file:/, '') })
    const r = await this.f(`https://api.telegram.org/file/bot${this.token}/${file.file_path}`, { timeoutMs: timeoutOf('media') })
    // A refusal is an error, not the file. Only the status is said: the address carries the bot's token.
    if (!r.ok) throw new Error(`file download ${r.status}`)
    return { data: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get('content-type') ?? 'application/octet-stream' }
  }

  /** Points the bot's webhook at the app, with the secret Telegram echoes back. */
  setWebhook(url: string, secret: string) {
    return this.call('setWebhook', { url, secret_token: secret, allowed_updates: ['message', 'edited_message', 'message_reaction'], drop_pending_updates: false })
  }
}

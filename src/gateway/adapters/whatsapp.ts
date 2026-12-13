// WhatsApp Cloud API. Inbound: the messages webhook (text, media, voice
// notes, location, reactions, button replies, system messages). Outbound:
// text, threaded replies (context.message_id), reactions, media by link, and
// authentication templates for sign-in codes.
//
// Users are matched by phone number and by BSUID (`user_id`): Meta withholds
// the number for users with WhatsApp usernames. A threadId is the user's
// number, or "bsuid:<BSUID>" when no number was shared.
import { CAPABILITIES, type Attachment, type Channel, type Inbound, type Outbound } from '../types.ts'
import { timed, timeoutOf, type TimedFetch } from '../../http.ts'

const GRAPH = 'https://graph.facebook.com/v23.0'

export interface WhatsAppConfig {
  token: string
  phoneNumberId: string
  fetch?: typeof fetch
}

type Json = Record<string, any>

/**
 * A message a provider took and reported later as never delivered: its id, the provider's code and words. WhatsApp
 * also says the number it was for (`to`) and which of Impulse's lines sent it (`line`, its phone number id), which
 * tells a sign-in code, sent from the sign-in line and kept nowhere else, from a message on record.
 */
export interface LateFailure { providerId: string; code: string; why: string; to?: string; line?: string }

/**
 * The "failed" statuses in one webhook body. Meta takes some messages and only then reports that they never
 * arrived (its billing error 131042 among them), as a status with the error's code and title.
 */
export function failedStatuses(body: Json): LateFailure[] {
  const out: LateFailure[] = []
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== 'messages') continue
      for (const s of change.value?.statuses ?? []) {
        if (s.status !== 'failed' || !s.id) continue
        const e = s.errors?.[0] ?? {}
        const to = /^\d{6,15}$/.test(String(s.recipient_id ?? '')) ? { to: `+${s.recipient_id}` } : {}
        const line = change.value?.metadata?.phone_number_id ? { line: String(change.value.metadata.phone_number_id) } : {}
        // Meta's reason in full: the title names the kind of failure, and the details say what it was about this
        // message. One person's replies were once refused seconds after they wrote, and only the code was kept.
        const title = String(e.title ?? e.message ?? 'failed')
        const details = String(e.error_data?.details ?? '')
        const why = (details && details !== title ? `${title}. ${details}` : title).slice(0, 300)
        out.push({ providerId: String(s.id), code: String(e.code ?? 'unknown'), why, ...to, ...line })
      }
    }
  }
  return out
}

/** Turns one webhook body into inbound events (statuses are read by failedStatuses). */
export function parseWhatsApp(body: Json): Inbound[] {
  const out: Inbound[] = []
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field === 'calls') {
        for (const c of change.value?.calls ?? []) {
          if (c.event !== 'connect' || c.direction !== 'USER_INITIATED') continue
          const from = c.from ?? ''
          out.push({ id: `call:${c.id}`, channel: 'whatsapp', from, ...(c.from_user_id ? { bsuid: c.from_user_id } : {}), threadId: from || `bsuid:${c.from_user_id}`, at: new Date(Number(c.timestamp) * 1000), kind: 'call', callId: c.id, ...(c.session?.sdp ? { sdp: c.session.sdp } : {}) })
        }
        continue
      }
      if (change.field !== 'messages') continue
      const v = change.value ?? {}
      const to = v.metadata?.phone_number_id as string | undefined
      const contacts: Json[] = v.contacts ?? []
      for (const m of v.messages ?? []) {
        const contact = contacts.find((c) => (m.from && c.wa_id === m.from) || (m.from_user_id && c.user_id === m.from_user_id)) ?? contacts[0] ?? {}
        const from: string = m.from ? `+${String(m.from).replace(/^\+/, '')}` : ''
        const bsuid: string | undefined = m.from_user_id ?? contact.user_id
        const base = {
          id: m.id as string,
          channel: 'whatsapp' as const,
          from,
          ...(bsuid ? { bsuid } : {}),
          ...(contact.profile?.name ? { profileName: contact.profile.name as string } : {}),
          ...(to ? { to } : {}),
          threadId: from || `bsuid:${bsuid}`,
          at: new Date(Number(m.timestamp) * 1000),
        }
        const replyTo: string | undefined = m.context?.id
        const media = (kind: string): Attachment => ({ url: `wa-media:${m[kind].id}`, mime: m[kind].mime_type ?? 'application/octet-stream', ...(m[kind].filename ? { name: m[kind].filename } : {}) })
        switch (m.type) {
          case 'text':
            out.push({ ...base, kind: 'text', text: m.text.body, ...(replyTo ? { replyTo } : {}) })
            break
          case 'button':
            out.push({ ...base, kind: 'text', text: m.button.text, ...(replyTo ? { replyTo } : {}) })
            break
          case 'interactive': {
            const r = m.interactive?.button_reply ?? m.interactive?.list_reply
            if (r) out.push({ ...base, kind: 'text', text: r.title, ...(r.id ? { pick: String(r.id) } : {}), ...(replyTo ? { replyTo } : {}) })
            break
          }
          case 'reaction':
            if (m.reaction?.emoji) out.push({ ...base, kind: 'reaction', emoji: m.reaction.emoji, target: m.reaction.message_id })
            break
          case 'audio':
            if (m.audio?.voice) out.push({ ...base, kind: 'voice_note', audio: media('audio'), ...(replyTo ? { replyTo } : {}) })
            else out.push({ ...base, kind: 'text', text: '', attachments: [media('audio')], ...(replyTo ? { replyTo } : {}) })
            break
          case 'image':
          case 'video':
          case 'document':
          case 'sticker':
            out.push({ ...base, kind: 'text', text: m[m.type].caption ?? '', attachments: [media(m.type)], ...(replyTo ? { replyTo } : {}) })
            break
          case 'location':
            out.push({ ...base, kind: 'location', lat: m.location.latitude, lon: m.location.longitude })
            break
          case 'system':
            if (m.system?.type === 'user_changed_number' || m.system?.type === 'user_changed_user_id') {
              out.push({
                ...base,
                ...(m.system.user_id ? { bsuid: m.system.user_id } : {}),
                kind: 'identity_changed',
                ...(m.system.previous_user_id ? { previousBsuid: m.system.previous_user_id } : {}),
                ...(m.system.wa_id ? { newFrom: `+${m.system.wa_id}` } : {}),
              })
            }
            break
        }
      }
    }
  }
  return out
}

function recipient(threadId: string): Json {
  return threadId.startsWith('bsuid:') ? { recipient: threadId.slice(6) } : { to: threadId.replace(/^\+/, '') }
}

export class WhatsAppChannel implements Channel {
  readonly kind = 'whatsapp' as const
  readonly capabilities = CAPABILITIES.whatsapp
  private readonly f: TimedFetch
  private readonly cfg: WhatsAppConfig
  constructor(cfg: WhatsAppConfig) {
    this.cfg = cfg
    this.f = timed('whatsapp', cfg.fetch)
  }

  private async post(path: string, body: Json): Promise<Json> {
    const r = await this.f(`${GRAPH}/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.cfg.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await r.json()) as Json
    // Meta's code is usually in its words ("(#131030) ..."), not always: it is added when they leave it out.
    const code = data.error?.code && !String(data.error.message).includes(`(#${data.error.code})`) ? ` (#${data.error.code})` : ''
    if (!r.ok) throw new Error(`WhatsApp ${path} ${r.status}: ${data.error?.message ?? JSON.stringify(data)}${code}`)
    return data
  }

  async send(threadId: string, m: Outbound): Promise<{ messageId: string }> {
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', ...recipient(threadId) }
    let body: Json
    switch (m.kind) {
      case 'text':
        if (m.attachments?.length) {
          const a = m.attachments[0]!
          const type = a.mime.startsWith('image/') ? 'image' : a.mime.startsWith('video/') ? 'video' : a.mime.startsWith('audio/') ? 'audio' : 'document'
          body = { ...base, type, [type]: { link: a.url, ...(type !== 'audio' && m.text ? { caption: m.text } : {}), ...(type === 'document' && a.name ? { filename: a.name } : {}) } }
        } else if (m.choices && m.choices.options.length <= 10 && m.choices.prompt.length <= 1024) {
          // WhatsApp's own list: a button that opens the options, each with its reason. A title over 24 characters
          // or a reason over 72 is cut, as WhatsApp refuses longer; the reply is the title, which answers it.
          const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
          body = { ...base, type: 'interactive', interactive: { type: 'list', body: { text: m.choices.prompt }, action: { button: 'Choose', sections: [{ title: 'Options', rows: [...m.choices.options.map((o) => ({ id: o.id, title: cut(o.title, 24), ...(o.description ? { description: cut(o.description, 72) } : {}) })), { id: 'not-yet', title: 'Not yet' }] }] } } }
        } else body = { ...base, type: 'text', text: { body: m.text, preview_url: true } }
        if (m.replyTo) body.context = { message_id: m.replyTo }
        break
      case 'reaction':
        body = { ...base, type: 'reaction', reaction: { message_id: m.target, emoji: m.emoji } }
        break
      case 'voice_note':
        // OGG/Opus goes as a voice message, not a plain audio file, so it shows with a microphone and a play button.
        // WhatsApp takes no other format as one.
        body = { ...base, type: 'audio', audio: { link: m.audio.url, ...(/ogg/i.test(m.audio.mime) ? { voice: true } : {}) } }
        break
      case 'contact_card':
        return { messageId: '' }
    }
    const data = await this.post(`${this.cfg.phoneNumberId}/messages`, body)
    return { messageId: data.messages?.[0]?.id ?? '' }
  }

  /** Marks a message read and shows the typing indicator while the agent works. */
  async typing(messageId: string): Promise<void> {
    await this.post(`${this.cfg.phoneNumberId}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: messageId, typing_indicator: { type: 'text' } }).catch(() => {})
  }

  /** Downloads inbound media (wa-media:<id>) with the access token. */
  async media(ref: string): Promise<{ data: Uint8Array; mime: string }> {
    const id = ref.replace(/^wa-media:/, '')
    const found = await this.f(`${GRAPH}/${id}`, { headers: { authorization: `Bearer ${this.cfg.token}` } })
    // A refusal is an error, not the file: its error page would otherwise be kept as the photo or voice note.
    if (!found.ok) throw new Error(`media lookup ${found.status}`)
    const meta = (await found.json()) as Json
    const r = await this.f(meta.url, { headers: { authorization: `Bearer ${this.cfg.token}` }, timeoutMs: timeoutOf('media') })
    if (!r.ok) throw new Error(`media download ${r.status}`)
    return { data: new Uint8Array(await r.arrayBuffer()), mime: meta.mime_type ?? 'application/octet-stream' }
  }

  /** Answers a WhatsApp call with an SDP answer: pre-accept (start media), then accept. */
  async acceptCall(callId: string, sdp: string) {
    for (const action of ['pre_accept', 'accept']) {
      await this.post(`${this.cfg.phoneNumberId}/calls`, { messaging_product: 'whatsapp', call_id: callId, action, session: { sdp_type: 'answer', sdp } })
    }
  }

  async rejectCall(callId: string) {
    await this.post(`${this.cfg.phoneNumberId}/calls`, { messaging_product: 'whatsapp', call_id: callId, action: 'reject' }).catch(() => {})
  }

  /** Sends a sign-in code with an approved authentication template (copy-code button). */
  async sendCode(phone: string, code: string, template: string, language = 'en_US'): Promise<string> {
    const data = await this.post(`${this.cfg.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      to: phone.replace(/^\+/, ''),
      type: 'template',
      template: {
        name: template,
        language: { code: language },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: code }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
        ],
      },
    })
    return data.messages?.[0]?.id ?? ''
  }
}

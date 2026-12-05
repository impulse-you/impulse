// Twilio SMS (and MMS). Inbound: the messaging webhook (form fields).
// Outbound: Messages API. A threadId is the user's E.164 number. SMS has no
// reactions or threads; deliver.fit() turns those into text.
import { CAPABILITIES, type Channel, type Inbound, type Outbound } from '../types.ts'
import { timed, timeoutOf, type TimedFetch } from '../../http.ts'

/**
 * The address Twilio sends a text to, and signs its requests over: the route's signature check and the fallback
 * script (scripts/twilio-fallback.ts) both use it, so the fallback is signed for the address that checks it.
 */
export const smsWebhookUrl = (publicUrl: string) => `${publicUrl.replace(/\/$/, '')}/api/webhooks/twilio/sms`

export function parseTwilio(form: Record<string, string>): Inbound[] {
  const from = form.From ?? ''
  const base = { id: form.MessageSid ?? form.SmsSid ?? '', channel: 'sms' as const, from, to: form.To ?? '', threadId: from, at: new Date() }
  const n = Number(form.NumMedia ?? 0)
  const attachments = Array.from({ length: n }, (_, i) => ({ url: form[`MediaUrl${i}`]!, mime: form[`MediaContentType${i}`] ?? 'application/octet-stream' }))
  if (form.Latitude && form.Longitude) return [{ ...base, kind: 'location', lat: Number(form.Latitude), lon: Number(form.Longitude) }]
  return [{ ...base, kind: 'text', text: form.Body ?? '', ...(attachments.length ? { attachments } : {}) }]
}

/** A text Twilio took and reported later as failed or undelivered (its status callback): its id and Twilio's code. */
export function twilioFailure(form: Record<string, string>): { providerId: string; code: string; why: string } | undefined {
  if (form.MessageStatus !== 'failed' && form.MessageStatus !== 'undelivered') return undefined
  const id = form.MessageSid ?? form.SmsSid
  return id ? { providerId: id, code: form.ErrorCode || 'unknown', why: form.MessageStatus } : undefined
}

export interface TwilioConfig {
  sid: string
  token: string
  from: string
  /** Where Twilio reports a text that failed after it was taken. */
  statusCallback?: string
  fetch?: typeof fetch
}

export class TwilioChannel implements Channel {
  readonly kind = 'sms' as const
  readonly capabilities = CAPABILITIES.sms
  private readonly f: TimedFetch
  private readonly cfg: TwilioConfig
  constructor(cfg: TwilioConfig) {
    this.cfg = cfg
    this.f = timed('twilio', cfg.fetch)
  }

  private auth() {
    return 'Basic ' + Buffer.from(`${this.cfg.sid}:${this.cfg.token}`).toString('base64')
  }

  async sms(to: string, body: string, mediaUrl?: string): Promise<string> {
    const form = new URLSearchParams({ To: to, From: this.cfg.from, Body: body })
    if (mediaUrl) form.set('MediaUrl', mediaUrl)
    if (this.cfg.statusCallback) form.set('StatusCallback', this.cfg.statusCallback)
    const r = await this.f(`https://api.twilio.com/2010-04-01/Accounts/${this.cfg.sid}/Messages.json`, {
      method: 'POST',
      headers: { authorization: this.auth(), 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
    })
    const data = (await r.json()) as Record<string, any>
    if (!r.ok) throw new Error(`Twilio ${r.status}: ${data.message}${data.code ? ` (#${data.code})` : ''}`)
    return data.sid
  }

  async send(threadId: string, m: Outbound): Promise<{ messageId: string }> {
    if (m.kind === 'text') return { messageId: await this.sms(threadId, m.text, m.attachments?.[0]?.url) }
    if (m.kind === 'reaction') return { messageId: await this.sms(threadId, m.emoji) }
    if (m.kind === 'voice_note') return { messageId: await this.sms(threadId, m.transcript, m.audio.url) }
    return { messageId: '' }
  }

  /** Twilio media URLs need the account's credentials. */
  async media(url: string): Promise<{ data: Uint8Array; mime: string }> {
    const r = await this.f(url, { headers: { authorization: this.auth() }, timeoutMs: timeoutOf('media') })
    // A refusal is an error, not the file: its error page would otherwise be kept as the picture.
    if (!r.ok) throw new Error(`media download ${r.status}`)
    return { data: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get('content-type') ?? 'application/octet-stream' }
  }

  /** Points a number's SMS and voice webhooks at the app. */
  async configureNumber(phoneSid: string, smsUrl: string, voiceUrl?: string) {
    const form = new URLSearchParams({ SmsUrl: smsUrl, SmsMethod: 'POST', ...(voiceUrl ? { VoiceUrl: voiceUrl, VoiceMethod: 'POST' } : {}) })
    const r = await this.f(`https://api.twilio.com/2010-04-01/Accounts/${this.cfg.sid}/IncomingPhoneNumbers/${phoneSid}.json`, {
      method: 'POST',
      headers: { authorization: this.auth(), 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
    })
    if (!r.ok) throw new Error(`Twilio number config ${r.status}: ${await r.text()}`)
  }
}

// The agent's own email through Resend. Inbound: the email.received webhook
// (catch-all on mail.impulse.you); the body is fetched from Resend. Outbound:
// POST /emails from the user's agent address, threaded with In-Reply-To.
// A threadId is the other party's address.
import { CAPABILITIES, type Channel, type Inbound, type Outbound } from '../types.ts'
import { timed, timeoutOf, type TimedFetch } from '../../http.ts'

type Json = Record<string, any>

export interface ReceivedEmail {
  id: string
  from: string
  to: string[]
  cc: string[]
  subject: string
  text: string
  messageId: string
  attachments: Array<{ id: string; filename: string; contentType: string }>
}

/** The agent addresses (on our mail domain) an inbound email was sent to. */
export function agentRecipients(e: { to: string[]; cc?: string[] }, domain: string): string[] {
  return [...e.to, ...(e.cc ?? [])].map((a) => (a.match(/<([^>]+)>/)?.[1] ?? a).trim().toLowerCase()).filter((a) => a.endsWith(`@${domain}`))
}

export function bareAddress(a: string): string {
  return (a.match(/<([^>]+)>/)?.[1] ?? a).trim().toLowerCase()
}

export function emailToInbound(e: ReceivedEmail, owner: string): Inbound {
  return {
    id: `email:${e.id}`,
    channel: 'email',
    from: bareAddress(e.from),
    to: owner,
    threadId: bareAddress(e.from),
    at: new Date(),
    kind: 'text',
    text: `Email from ${e.from}${e.to.length ? `\nTo: ${e.to.join(', ')}` : ''}${e.cc.length ? `\nCc: ${e.cc.join(', ')}` : ''}\nSubject: ${e.subject}${e.messageId ? `\nMessage-ID: ${e.messageId} (to reply in this thread, use agent_email_send with in_reply_to and the other people on cc)` : ''}\n\n${e.text}`.trim(),
    ...(e.attachments.length ? { attachments: e.attachments.map((a) => ({ url: `resend-att:${e.id}:${a.id}`, mime: a.contentType, name: a.filename })) } : {}),
  }
}

export class EmailChannel implements Channel {
  readonly kind = 'email' as const
  readonly capabilities = CAPABILITIES.email
  private readonly f: TimedFetch
  /** `from` is the user's agent address with display name, e.g. "Sam's Impulse <ab12cd@mail.impulse.you>". */
  private readonly key: string
  private readonly from: string
  constructor(key: string, from: string, fetchImpl?: typeof fetch) {
    this.key = key
    this.from = from
    this.f = timed('resend', fetchImpl)
  }

  async api(method: string, path: string, body?: Json): Promise<Json> {
    const r = await this.f(`https://api.resend.com${path}`, {
      method,
      headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const data = (await r.json()) as Json
    if (!r.ok) throw new Error(`Resend ${path} ${r.status}: ${data.message ?? JSON.stringify(data)}`)
    return data
  }

  async email(to: string, subject: string, text: string, opts: { inReplyTo?: string; cc?: string[] } = {}): Promise<string> {
    const data = await this.api('POST', '/emails', {
      from: this.from,
      to: [to],
      ...(opts.cc?.length ? { cc: opts.cc } : {}),
      subject,
      text,
      ...(opts.inReplyTo ? { headers: { 'In-Reply-To': opts.inReplyTo, References: opts.inReplyTo } } : {}),
    })
    return data.id
  }

  async send(threadId: string, m: Outbound): Promise<{ messageId: string }> {
    if (m.kind !== 'text') return { messageId: '' }
    const [subject, ...rest] = m.text.startsWith('Subject: ') ? m.text.slice(9).split('\n') : ['Re: your message', m.text]
    return { messageId: await this.email(threadId, subject!.trim(), rest.join('\n').trim() || m.text, m.replyTo ? { inReplyTo: m.replyTo } : {}) }
  }

  /** Downloads one attachment of a received email ("resend-att:<email id>:<attachment id>"). */
  async media(ref: string): Promise<{ data: Uint8Array; mime: string }> {
    const [, emailId, attId] = ref.match(/^resend-att:([^:]+):(.+)$/) ?? []
    if (!emailId || !attId) throw new Error('not an email attachment')
    const d = await this.api('GET', `/emails/receiving/${emailId}/attachments/${attId}`)
    const r = await this.f(String(d.download_url), { timeoutMs: timeoutOf('media') })
    if (!r.ok) throw new Error(`attachment download ${r.status}`)
    return { data: new Uint8Array(await r.arrayBuffer()), mime: String(d.content_type ?? r.headers.get('content-type') ?? 'application/octet-stream') }
  }

  /** Fetches a received email's content (the webhook carries only metadata). */
  async received(id: string): Promise<ReceivedEmail> {
    const d = await this.api('GET', `/emails/receiving/${id}`)
    return {
      id,
      from: d.from,
      to: d.to ?? [],
      cc: d.cc ?? [],
      subject: d.subject ?? '',
      text: d.text ?? (d.html ? String(d.html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : ''),
      messageId: d.message_id ?? '',
      attachments: (d.attachments ?? []).map((a: Json) => ({ id: a.id, filename: a.filename, contentType: a.content_type })),
    }
  }
}

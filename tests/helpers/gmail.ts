// A stand-in Gmail for tests, answering through tests/helpers/offline.ts the calls the Google tools make:
// messages with their labels, search (the test says what each query finds), drafts, sending and labels.
// What was sent and every call made are kept for the test to check.
import { reply, standIn } from './offline.ts'

type Json = Record<string, any>

export interface Mail {
  id: string
  threadId: string
  labels: Set<string>
  headers: Record<string, string>
  body: string
}

/** An email as it was sent, read back from the raw message (or the draft it was sent from). */
export interface Sent {
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
  inReplyTo: string
  threadId?: string
  draft?: string
}

export function decodeRaw(raw: string): Omit<Sent, 'threadId' | 'draft'> {
  const text = Buffer.from(raw, 'base64url').toString('utf8')
  const at = text.indexOf('\r\n\r\n')
  const head = text.slice(0, at)
  const h = (n: string) => head.match(new RegExp(`^${n}: (.*)$`, 'mi'))?.[1] ?? ''
  return { to: h('To'), cc: h('Cc'), bcc: h('Bcc'), subject: h('Subject'), inReplyTo: h('In-Reply-To'), body: text.slice(at + 4) }
}

export const encodeRaw = (f: { to: string; subject: string; body: string; cc?: string; bcc?: string }) =>
  Buffer.from([`To: ${f.to}`, ...(f.cc ? [`Cc: ${f.cc}`] : []), ...(f.bcc ? [`Bcc: ${f.bcc}`] : []), `Subject: ${f.subject}`, 'Content-Type: text/plain; charset=UTF-8', '', f.body].join('\r\n')).toString('base64url')

export function fakeGmail() {
  const mail = new Map<string, Mail>()
  const drafts = new Map<string, { raw: string; threadId: string; files?: Array<{ name: string; size: number }> }>()
  const labels = new Map<string, string>(['INBOX', 'TRASH', 'SPAM', 'UNREAD', 'STARRED', 'IMPORTANT', 'SENT', 'DRAFT'].map((l) => [l, l]))
  const sent: Sent[] = []
  const calls: Array<{ method: string; path: string; query: URLSearchParams; body?: Json }> = []
  /** What a search finds, by query: every message unless the test says otherwise. */
  const g = { search: (_q: string): string[] => [...mail.keys()], refuseSend: false }

  const asMessage = (m: Mail) => ({
    id: m.id,
    threadId: m.threadId,
    labelIds: [...m.labels],
    snippet: m.body.slice(0, 100),
    payload: { mimeType: 'text/plain', headers: Object.entries(m.headers).map(([name, value]) => ({ name, value })), body: { data: Buffer.from(m.body).toString('base64url') } },
  })
  const asDraft = (id: string, d: { raw: string; threadId: string; files?: Array<{ name: string; size: number }> }) => {
    const r = decodeRaw(d.raw)
    const headers = [['To', r.to], ['Cc', r.cc], ['Bcc', r.bcc], ['Subject', r.subject], ['In-Reply-To', r.inReplyTo]].filter(([, v]) => v).map(([name, value]) => ({ name, value }))
    const text = { mimeType: 'text/plain', body: { data: Buffer.from(r.body).toString('base64url') } }
    const payload = d.files?.length
      ? { mimeType: 'multipart/mixed', headers, parts: [text, ...d.files.map((f, n) => ({ filename: f.name, mimeType: 'application/pdf', body: { attachmentId: `A${n}`, size: f.size } }))] }
      : { ...text, headers }
    return { id, message: { id: `m-${id}`, threadId: d.threadId, payload } }
  }

  const stop = standIn('gmail.googleapis.com', async (req) => {
    const url = new URL(req.url)
    const p = url.pathname.replace('/gmail/v1/users/me', '')
    const method = req.method
    const body = method === 'POST' && req.headers.get('content-type')?.includes('json') ? ((await req.json()) as Json) : undefined
    calls.push({ method, path: p, query: url.searchParams, ...(body ? { body } : {}) })
    if (p === '/messages' && method === 'GET') {
      const ids = g.search(url.searchParams.get('q') ?? '')
      const max = Number(url.searchParams.get('maxResults') ?? 100)
      const from = Number(url.searchParams.get('pageToken') ?? 0)
      return reply({ messages: ids.slice(from, from + max).map((id) => ({ id, threadId: mail.get(id)?.threadId ?? id })), resultSizeEstimate: ids.length, ...(from + max < ids.length ? { nextPageToken: String(from + max) } : {}) })
    }
    if (p === '/messages/batchModify') {
      if (body!.ids.length > 1000) return reply({ error: { message: 'Too many ids' } }, 400)
      for (const id of body!.ids as string[]) {
        const m = mail.get(id)
        if (!m) return reply({ error: { message: 'Invalid id value' } }, 400)
        for (const l of body!.removeLabelIds ?? []) m.labels.delete(l)
        for (const l of body!.addLabelIds ?? []) m.labels.add(l)
      }
      return new Response(null, { status: 204 })
    }
    if (p === '/messages/send') {
      if (g.refuseSend) return reply({ error: { message: 'Backend Error' } }, 500)
      sent.push({ ...decodeRaw(body!.raw), ...(body!.threadId ? { threadId: body!.threadId } : {}) })
      return reply({ id: `sent-${sent.length}`, threadId: body!.threadId ?? `ts-${sent.length}` })
    }
    const one = p.match(/^\/messages\/([^/]+)$/)
    if (one && method === 'GET') {
      const m = mail.get(one[1]!)
      return m ? reply(asMessage(m)) : reply({ error: { message: 'Requested entity was not found.' } }, 404)
    }
    if (p === '/drafts' && method === 'POST') {
      const id = `d${drafts.size + 1}`
      drafts.set(id, { raw: body!.message.raw, threadId: body!.message.threadId ?? `td-${id}` })
      return reply({ id, message: { id: `m-${id}` } })
    }
    if (p === '/drafts' && method === 'GET') {
      const q = url.searchParams.get('q') ?? ''
      const to = q.match(/to:(\S+)/)?.[1] ?? ''
      const subject = q.match(/subject:"([^"]*)"/)?.[1] ?? ''
      const hits = [...drafts].filter(([, d]) => { const r = decodeRaw(d.raw); return r.to.includes(to) && r.subject.includes(subject) })
      return reply({ drafts: hits.map(([id]) => ({ id })) })
    }
    if (p === '/drafts/send') {
      const d = drafts.get(body!.id)
      if (!d) return reply({ error: { message: 'No such draft' } }, 404)
      drafts.delete(body!.id)
      sent.push({ ...decodeRaw(d.raw), threadId: d.threadId, draft: body!.id })
      return reply({ id: `sent-${sent.length}` })
    }
    const draft = p.match(/^\/drafts\/([^/]+)$/)
    if (draft && method === 'GET') {
      const d = drafts.get(draft[1]!)
      return d ? reply(asDraft(draft[1]!, d)) : reply({ error: { message: 'Requested entity was not found.' } }, 404)
    }
    if (p === '/labels' && method === 'GET') return reply({ labels: [...labels].map(([id, name]) => ({ id, name })) })
    if (p === '/labels' && method === 'POST') {
      const id = `Label_${labels.size}`
      labels.set(id, body!.name)
      return reply({ id, name: body!.name })
    }
    return reply({ error: { message: `the fake Gmail does not know ${method} ${p}` } }, 404)
  })

  return {
    mail, drafts, labels, sent, calls, stop,
    set search(f: (q: string) => string[]) { g.search = f },
    /** Gmail fails every send from now on. */
    set refuseSend(on: boolean) { g.refuseSend = on },
    /** Puts a message in the mailbox (in the inbox unless labels say otherwise). */
    add(m: { id: string; from: string; subject: string; to?: string; body?: string; labels?: string[]; headers?: Record<string, string> }) {
      mail.set(m.id, {
        id: m.id,
        threadId: `t-${m.id}`,
        labels: new Set(m.labels ?? ['INBOX']),
        headers: { From: m.from, To: m.to ?? 'me@gmail.com', Subject: m.subject, 'Message-ID': `<${m.id}@mail.example>`, ...(m.headers ?? {}) },
        body: m.body ?? '',
      })
    },
    /** The person changes a draft in Gmail (its words, or the files attached to it). */
    editDraft(id: string, f: { to: string; subject: string; body: string; files?: Array<{ name: string; size: number }> }) {
      const d = drafts.get(id)!
      drafts.set(id, { ...d, raw: encodeRaw(f), ...(f.files ? { files: f.files } : {}) })
    },
    /** Calls that changed something (sent, moved, labelled), as "METHOD path". */
    changes: () => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`),
  }
}

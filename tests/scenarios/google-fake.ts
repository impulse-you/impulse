// A fake Google Workspace for scenarios: an inbox, a calendar and sent
// mail, answering the Gmail and Calendar calls the tools make. Installed
// by replacing fetch for googleapis.com only.
type Json = Record<string, any>

export interface FakeMail {
  id: string
  from: string
  to: string
  subject: string
  date: string
  body: string
}

export function installFakeGoogle(inbox: FakeMail[], calendar: Json[]) {
  const sent: Array<{ to: string; subject: string; body: string; threadId?: string }> = []
  const drafts = new Map<string, { raw: string; threadId?: string }>()
  const real = globalThis.fetch
  const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } })
  const decode = (raw: string) => {
    const text = Buffer.from(raw, 'base64url').toString('utf8')
    const [head, ...rest] = text.split('\r\n\r\n')
    const h = (n: string) => head!.match(new RegExp(`^${n}: (.*)$`, 'mi'))?.[1] ?? ''
    return { to: h('To'), subject: h('Subject'), body: rest.join('\r\n\r\n') }
  }
  const asMessage = (m: FakeMail) => ({
    id: m.id,
    threadId: `t-${m.id}`,
    snippet: m.body.slice(0, 120),
    payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: m.from }, { name: 'To', value: m.to }, { name: 'Subject', value: m.subject }, { name: 'Date', value: m.date }, { name: 'Message-ID', value: `<${m.id}@mail.example>` }], body: { data: Buffer.from(m.body).toString('base64url') } },
  })
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (!url.hostname.endsWith('googleapis.com')) return real(input as string, init)
    const body = init.body ? (JSON.parse(String(init.body)) as Json) : {}
    const p = url.pathname
    if (p.endsWith('/messages') && (init.method ?? 'GET') === 'GET') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      const words = q.split(/\s+/).filter((w) => w && !w.includes(':'))
      const from = q.match(/from:(\S+)/)?.[1]
      const hits = inbox.filter((m) => (!from || m.from.toLowerCase().includes(from)) && words.every((w) => `${m.subject} ${m.body} ${m.from}`.toLowerCase().includes(w)))
      return json({ messages: hits.map((m) => ({ id: m.id })) })
    }
    const one = p.match(/\/messages\/([^/]+)$/)
    if (one && one[1] !== 'send') {
      const m = inbox.find((x) => x.id === one[1])
      return m ? json(asMessage(m)) : json({ error: { message: 'not found' } }, 404)
    }
    if (p.endsWith('/drafts') && init.method === 'POST') {
      const id = `d${drafts.size + 1}`
      drafts.set(id, { raw: body.message.raw, threadId: body.message.threadId })
      return json({ id })
    }
    if (p.endsWith('/drafts/send')) {
      const d = drafts.get(body.id)
      if (!d) return json({ error: { message: 'no draft' } }, 404)
      sent.push({ ...decode(d.raw), threadId: d.threadId })
      return json({ id: `s${sent.length}` })
    }
    if (p.endsWith('/messages/send')) {
      sent.push({ ...decode(body.raw), threadId: body.threadId })
      return json({ id: `s${sent.length}` })
    }
    if (p.includes('/calendar/v3/calendars/primary/events') && (init.method ?? 'GET') === 'GET') return json({ items: calendar })
    if (p.includes('/calendar/v3/calendars/primary/events') && init.method === 'POST') {
      const e = { id: `e${calendar.length + 1}`, ...body, htmlLink: 'https://calendar.google.com/e' }
      calendar.push(e)
      return json(e)
    }
    return json({ items: [] })
  }) as typeof fetch
  return { sent, drafts, restore: () => (globalThis.fetch = real) }
}

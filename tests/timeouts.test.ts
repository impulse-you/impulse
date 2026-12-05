// Every call to another service gives up after a set time. One that hangs (a provider that took the connection
// and never answered) would otherwise hold a worker, a webhook or a reply for as long as the socket stays open.
import './helpers/no-providers.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fetchWith, TIMEOUT_MS } from '../src/http.ts'
import { WhatsAppChannel } from '../src/gateway/adapters/whatsapp.ts'
import { TelegramChannel } from '../src/gateway/adapters/telegram.ts'
import { LinqChannel } from '../src/gateway/adapters/linq.ts'
import { TwilioChannel } from '../src/gateway/adapters/twilio.ts'
import { EmailChannel } from '../src/gateway/adapters/email.ts'

/** A provider that takes the request and never answers, and ignores being told to stop. */
const hangs = (() => new Promise<Response>(() => {})) as typeof fetch

let server: Server
let base = ''
before(async () => {
  server = createServer((req, res) => {
    // Never answers.
    if (req.url === '/silent') return
    // Answers at once, then sends the body slowly: a long download, not a hang.
    res.writeHead(200, { 'content-type': 'text/plain' })
    let n = 0
    const t = setInterval(() => {
      res.write('x')
      if (++n === 6) (clearInterval(t), res.end())
    }, 40)
  })
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => server.close())

const quick = async <T>(f: () => Promise<T>) => {
  const t0 = Date.now()
  await assert.rejects(f(), /timed out/)
  return Date.now() - t0
}

test('each channel adapter gives up on a provider that never answers', async () => {
  for (const k of ['whatsapp', 'telegram', 'linq', 'twilio', 'resend'] as const) TIMEOUT_MS[k] = 60
  try {
    const channels = [
      new WhatsAppChannel({ token: 't', phoneNumberId: 'pn', fetch: hangs }),
      new TelegramChannel('t', hangs),
      new LinqChannel('k', hangs),
      new TwilioChannel({ sid: 'AC', token: 't', from: '+15550001111', fetch: hangs } as never),
    ]
    for (const ch of channels) assert.ok((await quick(() => ch.send('+15550002222', { kind: 'text', text: 'hi' }))) < 2000, ch.kind)
    assert.ok((await quick(() => new EmailChannel('k', 'Impulse <a@b.c>', hangs).email('x@y.z', 'hi', 'there'))) < 2000, 'email')
  } finally {
    for (const k of ['whatsapp', 'telegram', 'linq', 'twilio', 'resend'] as const) delete TIMEOUT_MS[k]
  }
})

test('a call over the network that hangs times out with the provider named', async () => {
  const ms = await quick(() => fetchWith('maps', `${base}/silent`, { timeoutMs: 80 }))
  assert.ok(ms >= 70 && ms < 2000, `${ms} ms`)
  await assert.rejects(fetchWith('maps', `${base}/silent`, { timeoutMs: 50 }), /maps/)
})

test("a caller's own signal still stops the call, before the timeout", async () => {
  const stop = new AbortController()
  setTimeout(() => stop.abort(new Error('the person hung up')), 30)
  await assert.rejects(fetchWith('maps', `${base}/silent`, { timeoutMs: 5000, signal: stop.signal }), /hung up/)
})

test('a stream is only timed until it starts: a long download is not cut off', async () => {
  const r = await fetchWith('r2', `${base}/slow`, { timeoutMs: 100, headersOnly: true })
  assert.equal(await r.text(), 'xxxxxx', 'the body took longer than the timeout and still arrived whole')
  // Timed as a whole, the same download is stopped.
  const whole = await fetchWith('r2', `${base}/slow`, { timeoutMs: 100 })
  await assert.rejects(whole.text())
})

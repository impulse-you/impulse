// Forms the way a good assistant does them (seen in an Instinct demo: an arrival health declaration filled from
// the person's own mail, confirmed before submitting, and the acknowledgement PDF sent back in the chat).
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { googleTools } from '../src/connect/google.ts'
import { MAIN_SYSTEM, TASK_SYSTEM } from '../src/agent/prompts.ts'
import { INITIATIVE_RULE } from '../src/worker.ts'
import { WAITING_RULE } from '../src/agent/followthrough.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const realFetch = globalThis.fetch
before(async () => {
  setKek(new LocalKek())
  if (hasDb) await wipe()
})
after(async () => {
  globalThis.fetch = realFetch
  setKek(undefined)
  if (hasDb) await closeDb()
})

test('an attachment can be taken out of an email and saved for sending in the chat', opts, async () => {
  const u = await users.create('+15550008200', { status: 'active', agentEmail: 'fm01@mail.impulse.you' })
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  const stored: Array<{ url: string; body: string; type: string | null; name: string | null }> = []
  globalThis.fetch = (async (input: string | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.includes('/attachments/A1')) return new Response(JSON.stringify({ data: Buffer.from('%PDF-1.4 ack').toString('base64url') }))
    if (url.includes('gmail.googleapis.com')) {
      return new Response(JSON.stringify({ id: 'm1', payload: { mimeType: 'multipart/mixed', parts: [{ mimeType: 'text/plain', body: { data: '' } }, { filename: 'ER2609.pdf', mimeType: 'application/pdf', body: { attachmentId: 'A1', size: 81920 } }] } }))
    }
    // Anything else is the file store.
    const req = typeof input === 'string' ? new Request(input, init) : input
    stored.push({ url, body: await req.text(), type: req.headers.get('content-type'), name: req.headers.get('x-amz-meta-name') })
    return new Response('', { status: 200 })
  }) as typeof fetch
  const tool = googleTools(u.id).find((t) => t.name === 'gmail_attachment')!
  assert.match(String(await tool.run({ id: 'm1' })), /ER2609\.pdf \(application\/pdf, 80 KB\)/)
  const saved = String(await tool.run({ id: 'm1', file: 'er2609' }))
  assert.match(saved, /Saved ER2609\.pdf: file id r2:files\/.+\. Send it with send_image/)
  assert.equal(stored.length, 1)
  assert.equal(stored[0]!.body, '%PDF-1.4 ack')
  assert.deepEqual([stored[0]!.type, stored[0]!.name], ['application/pdf', 'ER2609.pdf'])
  assert.match(stored[0]!.url, new RegExp(`files/${u.id}/`), 'kept under the person, where send_image will send it from')
})

test('official forms: the official site, details from what is known and checked, a yes before submitting, the confirmation sent', () => {
  for (const must of [/official site/, /look-alike/, /paid middleman/, /Passport Seva email/, /only what is still missing/, /see what it says and say yes/, /gmail_attachment, then send_image/]) assert.match(MAIN_SYSTEM, must)
  for (const must of [/Official forms/, /never guess a detail/, /ask_person with a short summary/, /screenshot of the confirmation with its reference number/]) assert.match(TASK_SYSTEM, must)
  assert.match(INITIATIVE_RULE, /Hope immigration went smoothly/)
  assert.match(MAIN_SYSTEM, /per night first, with the total for the stay beside it, taxes included when the site shows them/)
  // From comparing one person's hotel search on Instinct and on Impulse.
  for (const must of [/send one short read-back as you start/, /how many people and rooms/, /Never a bare "on it"/, /Three or more options to compare always go on a page/, /ask which matters more/, /don't widen the search/]) assert.match(MAIN_SYSTEM, must)
  assert.match(TASK_SYSTEM, /Write the first one within your first few steps/)
  // The read-back asks "is that right?" with the work already going: that is not something to chase them for.
  assert.match(WAITING_RULE, /reads their request back for them to correct while the work has already started/)
  assert.match(TASK_SYSTEM, /each price per night with the total for the stay beside it/)
  assert.match(MAIN_SYSTEM, /If it isn't there, ask them for it plainly\. Never guess or invent a detail/)
})

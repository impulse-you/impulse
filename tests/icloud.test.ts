// Linking an iCloud email for iMessage, as Instinct does it: a code to their own number first ("to confirm it's you
// before we link an email"), then a check that the address can get iMessage at all, then a code sent to it over
// iMessage, which proves it is theirs. Only then do texts from it reach their Impulse.
import { api, codesSent, fakeDist, hasDb, liveChannels, opts, person, reset, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'

const im = new FakeChannel('imessage')
const saved = process.env.IMPULSE_LIMITS
before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  im.reachable.clear()
  im.opened.length = 0
  setChannels({ ...liveChannels, get: (k: string) => (k === 'imessage' ? im : liveChannels.get(k)) } as never)
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  saved === undefined ? delete process.env.IMPULSE_LIMITS : (process.env.IMPULSE_LIMITS = saved)
  await stopServer()
  if (hasDb) await closeDb()
})

/** Their own number confirmed, as the page's first step does. Returns the grant the next steps need. */
async function confirmed(cookie: string): Promise<string> {
  assert.equal((await api('/api/me/icloud/start', { cookie, body: {} })).status, 200)
  const r = await api('/api/me/icloud/confirm', { cookie, body: { code: codesSent.at(-1)!.code } })
  assert.equal(r.status, 200)
  return r.data.grant as string
}
const linked = async (userId: string) => (await q<{ external_id: string }>(`SELECT external_id FROM identities WHERE user_id = $1 AND channel = 'imessage' ORDER BY created_at`, [userId])).map((r) => r.external_id)

test('an iCloud email is linked only after their own number and the address itself are both confirmed', opts, async () => {
  const { u, cookie } = await person()
  // The old way, saving an address with no proof, is gone.
  assert.equal((await api('/api/me/icloud', { cookie, body: { email: 'sam@icloud.com' } })).status, 404)
  // Nothing can be sent to an address before their number is confirmed.
  assert.equal((await api('/api/me/icloud/send', { cookie, body: { grant: 'nonsense', email: 'sam@icloud.com' } })).status, 403)
  const grant = await confirmed(cookie)
  assert.equal(codesSent.at(-1)!.phone, u.phone, 'the first code goes to their own number')
  im.reachable.add('sam@icloud.com')
  assert.equal((await api('/api/me/icloud/send', { cookie, body: { grant, email: ' Sam@iCloud.com ' } })).status, 200)
  const sent = im.opened.at(-1)!
  assert.equal(sent.handle, 'sam@icloud.com')
  const code = sent.text.match(/\b(\d{6})\b/)![1]!
  assert.match(sent.text, /^\d{6} is your Impulse code to link this email\. Don't share it with anyone\.$/)
  const wrong = await api('/api/me/icloud/verify', { cookie, body: { grant, email: 'sam@icloud.com', code: code === '000000' ? '111111' : '000000' } })
  assert.deepEqual([wrong.status, wrong.data.error], [400, "That code isn't right."])
  assert.deepEqual(await linked(u.id), [], 'not linked on a wrong code')
  assert.equal((await api('/api/me/icloud/verify', { cookie, body: { grant, email: 'sam@icloud.com', code } })).status, 200)
  assert.deepEqual(await linked(u.id), ['sam@icloud.com'])
  // The grant is spent once the address is linked.
  assert.equal((await api('/api/me/icloud/send', { cookie, body: { grant, email: 'other@icloud.com' } })).status, 403)
})

test("an address that can't get iMessage is refused before anything is sent, as Instinct says it", opts, async () => {
  const { cookie } = await person()
  const grant = await confirmed(cookie)
  const r = await api('/api/me/icloud/send', { cookie, body: { grant, email: 'sam@gmail.com' } })
  assert.deepEqual([r.status, r.data.error], [422, "Couldn't reach that address over iMessage. Check it's the email you text from."])
  assert.equal(im.opened.length, 0)
  assert.equal((await api('/api/me/icloud/send', { cookie, body: { grant, email: 'not an email' } })).status, 400)
})

test("someone else's grant, or an address already linked to another account, links nothing", opts, async () => {
  const sam = await person()
  const kim = await person()
  const grant = await confirmed(sam.cookie)
  im.reachable.add('kim@icloud.com')
  assert.equal((await api('/api/me/icloud/send', { cookie: kim.cookie, body: { grant, email: 'kim@icloud.com' } })).status, 403, "Sam's grant is not Kim's")
  await q(`INSERT INTO identities (id, user_id, channel, external_id) VALUES (gen_random_uuid()::text, $1, 'imessage', 'kim@icloud.com')`, [kim.u.id])
  const taken = await api('/api/me/icloud/send', { cookie: sam.cookie, body: { grant, email: 'kim@icloud.com' } })
  assert.deepEqual([taken.status, taken.data.error], [409, 'That address is already linked to another Impulse account.'])
  assert.equal(im.opened.length, 0)
})

test('linking a new address replaces the one linked before, and keeps their phone on iMessage', opts, async () => {
  const { u, cookie } = await person()
  await q(`INSERT INTO identities (id, user_id, channel, external_id) VALUES (gen_random_uuid()::text, $1, 'imessage', 'old@icloud.com'), (gen_random_uuid()::text, $1, 'imessage', $2)`, [u.id, u.phone])
  const grant = await confirmed(cookie)
  im.reachable.add('new@icloud.com')
  await api('/api/me/icloud/send', { cookie, body: { grant, email: 'new@icloud.com' } })
  const code = im.opened.at(-1)!.text.match(/\b(\d{6})\b/)![1]!
  assert.equal((await api('/api/me/icloud/verify', { cookie, body: { grant, email: 'new@icloud.com', code } })).status, 200)
  assert.deepEqual((await linked(u.id)).sort(), [u.phone, 'new@icloud.com'].sort())
})

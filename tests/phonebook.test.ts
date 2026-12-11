// The contacts on a person's phone, once they connect them in the Android app (issue #348): which of them already
// use Impulse, the rest to invite, and names Impulse can look up. They are the person's own, and other people's
// numbers, so the rules are tight: only what was sent is kept, a sync replaces the set, there is a ceiling on how
// many numbers one account can put to the test in a day, someone who turned connecting off or blocked the person
// is never shown as being on Impulse, and disconnecting deletes every one.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { api, hasDb, limited, opts, person, q, start, stop, wipe } from './helpers/chat.ts'
import { users } from '../src/db/repo.ts'
import { requestConnection } from '../src/people/people.ts'
import { findInPhonebook } from '../src/people/phonebook.ts'
import { retentionPass } from '../src/db/retention.ts'

before(start)
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(stop)

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
const post = (token: string, path: string, body: unknown = {}) => api(path, undefined, body, bearer(token))
const get = (token: string, path: string) => api(path, undefined, undefined, bearer(token))
/** One whole sync: every contact in one batch, said to be the last. */
async function sync(token: string, contacts: Array<{ name: string; phone: string }>) {
  const r = await post(token, '/api/contacts/sync', { contacts, done: true })
  assert.equal(r.status, 200, r.text)
  return r.data
}
const kept = async (userId: string) => (await q<{ name: string; phone: string }>(`SELECT name, phone FROM phone_contacts WHERE user_id = $1 ORDER BY name, phone`, [userId])).map((r) => [r.name, r.phone])

// ---- Connecting them ----------------------------------------------------------------------------------------

test('contacts are kept for the signed-in person only, by name and number, and nothing else that was sent', opts, async () => {
  for (const path of ['/api/contacts/sync', '/api/contacts/add', '/api/contacts/disconnect']) assert.equal((await api(path, undefined, {})).status, 401, path)
  for (const path of ['/api/contacts', '/api/contacts/list']) assert.equal((await api(path, undefined)).status, 401, path)
  const { u, token } = await person('Asha Rao', '+12025550101')
  const answer = await sync(token, [
    { name: ' Meera  Shah ', phone: '+12025550111', email: 'meera@example.com', address: '1 Main St' } as never,
    { name: 'Dev', phone: '+919800000222' },
  ])
  assert.deepEqual(await kept(u.id), [['Dev', '+919800000222'], ['Meera Shah', '+12025550111']])
  assert.equal(answer.total, 2)
  const cols = (await q<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'phone_contacts' ORDER BY 1`)).map((r) => r.column_name)
  assert.deepEqual(cols, ['name', 'phone', 'synced_at', 'user_id'], 'there is nowhere to keep an email or an address')
})

test('a number that is not a whole international number, a name of nothing, and their own number are left out', opts, async () => {
  const { u, token } = await person('Asha Rao', '+12025550101')
  const answer = await sync(token, [
    { name: 'Local only', phone: '5550111' },
    { name: 'Letters', phone: '+1202555ABCD' },
    { name: 'Too long', phone: `+1${'2'.repeat(20)}` },
    { name: 'Me', phone: '+12025550101' },
    { name: '   ', phone: '+12025550112' },
    { name: `Long ${'x'.repeat(300)}`, phone: '+12025550113' },
    { name: 'Tab\tand\nline', phone: '+12025550114' },
    { name: 42, phone: '+12025550115' } as never,
    'nonsense' as never,
  ])
  const rows = await kept(u.id)
  assert.deepEqual(rows.map((r) => r[1]).sort(), ['+12025550112', '+12025550113', '+12025550114', '+12025550115'])
  // A contact with no name, or one that is not words, is listed by its number. A long name is cut. Line breaks are spaces.
  assert.equal(rows.find((r) => r[1] === '+12025550112')![0], '+12025550112')
  assert.equal(rows.find((r) => r[1] === '+12025550115')![0], '+12025550115')
  assert.equal(rows.find((r) => r[1] === '+12025550113')![0].length, 100)
  assert.equal(rows.find((r) => r[1] === '+12025550114')![0], 'Tab and line')
  assert.equal(answer.total, 4)
})

test('a sync replaces the set: someone taken off the phone is gone after it, and a renamed contact has their new name', opts, async () => {
  const { u, token } = await person()
  await sync(token, [{ name: 'Meera', phone: '+12025550111' }, { name: 'Dev', phone: '+12025550112' }])
  await q(`UPDATE phone_contacts SET synced_at = now() - interval '1 hour' WHERE user_id = $1`, [u.id])
  await sync(token, [{ name: 'Meera Shah', phone: '+12025550111' }, { name: 'Kiran', phone: '+12025550113' }])
  assert.deepEqual(await kept(u.id), [['Kiran', '+12025550113'], ['Meera Shah', '+12025550111']])
})

test('a long list goes up in batches, and only the last batch removes what was not sent', opts, async () => {
  const { u, token } = await person()
  await sync(token, [{ name: 'Old', phone: '+12025550199' }])
  await q(`UPDATE phone_contacts SET synced_at = now() - interval '1 hour' WHERE user_id = $1`, [u.id])
  const first = await post(token, '/api/contacts/sync', { contacts: [{ name: 'A', phone: '+12025550111' }] })
  assert.equal(first.status, 200)
  assert.ok(first.data.started)
  assert.equal((await kept(u.id)).length, 2, 'nothing is removed until the list is whole')
  const last = await post(token, '/api/contacts/sync', { contacts: [{ name: 'B', phone: '+12025550112' }], started: first.data.started, done: true })
  assert.equal(last.status, 200)
  assert.deepEqual(await kept(u.id), [['A', '+12025550111'], ['B', '+12025550112']])
  // More than a batch holds is refused whole, and a "started" that is no time is a bad request.
  const many = Array.from({ length: 501 }, (_, i) => ({ name: `P${i}`, phone: `+1202556${String(i).padStart(4, '0')}` }))
  assert.equal((await post(token, '/api/contacts/sync', { contacts: many })).status, 400)
  assert.equal((await post(token, '/api/contacts/sync', { contacts: [], started: 'soon' })).status, 400)
  assert.equal((await post(token, '/api/contacts/sync', { contacts: 'all of them' })).status, 400)
})

test('one account keeps only so many contacts, and starts only so many syncs a day', opts, async () => {
  const { u, token } = await person()
  process.env.IMPULSE_CONTACTS_PER_PERSON = '3'
  process.env.IMPULSE_CONTACT_SYNCS_PER_PERSON_PER_DAY = '2'
  try {
    await limited(async () => {
      const five = Array.from({ length: 5 }, (_, i) => ({ name: `P${i}`, phone: `+1202555011${i}` }))
      const one = await post(token, '/api/contacts/sync', { contacts: five, done: true })
      assert.equal(one.status, 200)
      assert.equal((await kept(u.id)).length, 3, 'the ceiling on how many numbers one account holds')
      assert.equal(one.data.total, 3)
      // A batch of a sync already started is not a new sync.
      assert.equal((await post(token, '/api/contacts/sync', { contacts: [], started: one.data.started, done: true })).status, 200)
      // The second sync of the day, within the day's numbers (two syncs' worth: six here, five already sent).
      assert.equal((await post(token, '/api/contacts/sync', { contacts: five.slice(0, 1), done: true })).status, 200)
      const third = await post(token, '/api/contacts/sync', { contacts: [], done: true })
      assert.equal(third.status, 429, 'so a script cannot put list after list of numbers to the test')
    })
  } finally {
    delete process.env.IMPULSE_CONTACTS_PER_PERSON
    delete process.env.IMPULSE_CONTACT_SYNCS_PER_PERSON_PER_DAY
  }
})

// ---- Who is on Impulse --------------------------------------------------------------------------------------

test('the people they know on Impulse are their contacts with an open account, and where each stands', opts, async () => {
  const asha = await person('Asha Rao', '+12025550101')
  const meera = await person('Meera Shah', '+12025550111')
  const dev = await person('Dev Mehta', '+12025550112')
  const kiran = await person('Kiran Bose', '+12025550113')
  assert.deepEqual((await get(asha.token, '/api/contacts')).data, { connected: false, total: 0, people: [] })
  await sync(asha.token, [
    { name: 'Meera (work)', phone: meera.u.phone },
    { name: 'Dev', phone: dev.u.phone },
    { name: 'Kiran', phone: kiran.u.phone },
    { name: 'Not on Impulse', phone: '+12025550190' },
  ])
  // Asked one, and connected with another.
  await requestConnection(asha.u, dev.u.phone)
  await requestConnection(asha.u, kiran.u.phone)
  await requestConnection(kiran.u, asha.u.phone)
  const got = await get(asha.token, '/api/contacts')
  assert.equal(got.status, 200)
  assert.equal(got.data.connected, true)
  assert.equal(got.data.total, 4)
  // By the name on the phone, never the name the other person gave Impulse: that is theirs to share.
  assert.deepEqual(got.data.people, [
    { name: 'Dev', phone: dev.u.phone, state: 'asked' },
    { name: 'Kiran', phone: kiran.u.phone, state: 'trusted' },
    { name: 'Meera (work)', phone: meera.u.phone, state: 'add' },
  ])
})

test('someone who turned connecting off, who is waiting, who left, or who blocked either way is not shown as on Impulse', opts, async () => {
  const asha = await person('Asha Rao', '+12025550101')
  const off = await person('Off', '+12025550111')
  const waiting = await person('Waiting', '+12025550112')
  const gone = await person('Gone', '+12025550113')
  const blockedMe = await person('Blocked me', '+12025550114')
  const iBlocked = await person('I blocked', '+12025550115')
  const fine = await person('Fine', '+12025550116')
  await users.update(off.u.id, { connectionsOn: false })
  await q(`UPDATE users SET status = 'waitlist' WHERE id = $1`, [waiting.u.id])
  await q(`UPDATE users SET status = 'deleted' WHERE id = $1`, [gone.u.id])
  await q(`INSERT INTO connections (id, from_user_id, to_user_id, to_phone, status) VALUES (gen_random_uuid()::text, $1, $2, $3, 'blocked')`, [blockedMe.u.id, asha.u.id, asha.u.phone])
  await q(`INSERT INTO connections (id, from_user_id, to_user_id, to_phone, status) VALUES (gen_random_uuid()::text, $1, $2, $3, 'blocked')`, [asha.u.id, iBlocked.u.id, iBlocked.u.phone])
  await sync(asha.token, [off, waiting, gone, blockedMe, iBlocked, fine].map((p) => ({ name: p.u.name!, phone: p.u.phone })))
  const got = await get(asha.token, '/api/contacts')
  assert.deepEqual(got.data.people.map((p: { name: string }) => p.name), ['Fine'])
  // They are not said to be absent either: each sits in the list to invite, like anyone not on Impulse.
  const list = await get(asha.token, '/api/contacts/list')
  assert.deepEqual(list.data.items.map((i: { name: string }) => i.name), ['Blocked me', 'Gone', 'I blocked', 'Off', 'Waiting'])
})

test('adding sends a request only to someone in their own contacts who is shown as on Impulse, and only so many a day', opts, async () => {
  const asha = await person('Asha Rao', '+12025550101')
  const meera = await person('Meera Shah', '+12025550111')
  const stranger = await person('Stranger', '+12025550112')
  await sync(asha.token, [{ name: 'Meera', phone: meera.u.phone }, { name: 'Nobody', phone: '+12025550190' }])
  // Not in their contacts: a number cannot be tested by trying to add it.
  assert.equal((await post(asha.token, '/api/contacts/add', { phone: stranger.u.phone })).status, 404)
  // In their contacts but not on Impulse: the same answer.
  assert.equal((await post(asha.token, '/api/contacts/add', { phone: '+12025550190' })).status, 404)
  assert.equal((await post(asha.token, '/api/contacts/add', { phone: 12 })).status, 400)
  const sent = await post(asha.token, '/api/contacts/add', { phone: meera.u.phone })
  assert.equal(sent.status, 200, sent.text)
  assert.equal(sent.data.state, 'asked')
  const [c] = await q<{ status: string }>(`SELECT status FROM connections WHERE from_user_id = $1 AND to_user_id = $2`, [asha.u.id, meera.u.id])
  assert.equal(c!.status, 'requested')
  const [told] = await q<{ kind: string }>(`SELECT kind FROM events WHERE user_id = $1 AND kind = 'connection_request'`, [meera.u.id])
  assert.ok(told, "her Impulse is told who asked, as when the agent sends a request")
  // Asked twice: nothing more is sent.
  assert.equal((await post(asha.token, '/api/contacts/add', { phone: meera.u.phone })).data.state, 'asked')
  assert.equal((await q(`SELECT 1 FROM connections WHERE from_user_id = $1`, [asha.u.id])).length, 1)

  const dev = await person('Dev', '+12025550113')
  await sync(asha.token, [{ name: 'Meera', phone: meera.u.phone }, { name: 'Dev', phone: dev.u.phone }])
  process.env.IMPULSE_CONNECTION_REQUESTS_PER_PERSON_PER_DAY = '1'
  try {
    await limited(async () => {
      await q(`DELETE FROM limits WHERE key = $1`, [`connect:${asha.u.id}`])
      assert.equal((await post(asha.token, '/api/contacts/add', { phone: dev.u.phone })).status, 200)
      await q(`DELETE FROM connections WHERE from_user_id = $1 AND to_user_id = $2`, [asha.u.id, dev.u.id])
      assert.equal((await post(asha.token, '/api/contacts/add', { phone: dev.u.phone })).status, 429)
    })
  } finally {
    delete process.env.IMPULSE_CONNECTION_REQUESTS_PER_PERSON_PER_DAY
  }
})

// ---- The list to invite -------------------------------------------------------------------------------------

test('the rest are listed by name, a page at a time, and can be searched by name or number', opts, async () => {
  const asha = await person('Asha Rao', '+12025550101')
  const meera = await person('Meera Shah', '+12025550111')
  const names = ['Bala', 'Chitra', 'Dinesh', 'Esha', 'Farah']
  await sync(asha.token, [{ name: 'Meera', phone: meera.u.phone }, ...names.map((n, i) => ({ name: n, phone: `+1202555012${i}` }))])
  const first = await get(asha.token, '/api/contacts/list?limit=2')
  assert.deepEqual(first.data.items, [{ name: 'Bala', phone: '+12025550120' }, { name: 'Chitra', phone: '+12025550121' }])
  assert.equal(first.data.more, true)
  const next = await get(asha.token, `/api/contacts/list?limit=2&after=${encodeURIComponent(first.data.next)}`)
  assert.deepEqual(next.data.items.map((i: { name: string }) => i.name), ['Dinesh', 'Esha'])
  const last = await get(asha.token, `/api/contacts/list?limit=2&after=${encodeURIComponent(next.data.next)}`)
  assert.deepEqual(last.data.items.map((i: { name: string }) => i.name), ['Farah'])
  assert.equal(last.data.more, false)
  // Meera is on Impulse and shown there, so she is not in the list to invite.
  assert.ok(![...first.data.items, ...next.data.items, ...last.data.items].some((i: { name: string }) => i.name === 'Meera'))
  assert.deepEqual((await get(asha.token, '/api/contacts/list?q=esh')).data.items.map((i: { name: string }) => i.name), ['Dinesh', 'Esha'])
  assert.deepEqual((await get(asha.token, '/api/contacts/list?q=0124')).data.items.map((i: { name: string }) => i.name), ['Farah'])
  // What is typed is words to find, never a pattern.
  assert.deepEqual((await get(asha.token, '/api/contacts/list?q=%25')).data.items, [])
  assert.equal((await get(asha.token, '/api/contacts/list?after=garbage')).status, 400)
  // Another person's contacts are never in it.
  const other = await person()
  assert.deepEqual((await get(other.token, '/api/contacts/list')).data.items, [])
})

// ---- Disconnecting, forgetting, and what Impulse can look up -------------------------------------------------

test('disconnecting deletes every one, and both the connecting and the disconnecting are kept as choices', opts, async () => {
  const { u, token } = await person()
  await sync(token, [{ name: 'Meera', phone: '+12025550111' }])
  await sync(token, [{ name: 'Meera', phone: '+12025550111' }])
  const r = await post(token, '/api/contacts/disconnect')
  assert.equal(r.status, 200)
  assert.deepEqual(await kept(u.id), [])
  assert.equal((await get(token, '/api/contacts')).data.connected, false)
  const consents = await q<{ payload: { setting: string; value: boolean } }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'consent' ORDER BY created_at`, [u.id])
  assert.deepEqual(consents.map((c) => [c.payload.setting, c.payload.value]), [['phoneContacts', true], ['phoneContacts', false]], 'connecting is noted once, however many times they sync')
  // Nothing to disconnect is not an error, and notes nothing.
  assert.equal((await post(token, '/api/contacts/disconnect')).status, 200)
  assert.equal((await q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'consent'`, [u.id])).length, 2)
})

test('contacts not refreshed for ninety days are removed, and an account that goes takes its contacts with it', opts, async () => {
  const a = await person()
  const b = await person()
  await sync(a.token, [{ name: 'Old', phone: '+12025550111' }, { name: 'Fresh', phone: '+12025550112' }])
  await sync(b.token, [{ name: 'Theirs', phone: '+12025550113' }])
  await q(`UPDATE phone_contacts SET synced_at = now() - interval '91 days' WHERE phone = '+12025550111'`)
  const out = await retentionPass()
  assert.equal(out.phoneContacts, 1)
  assert.deepEqual(await kept(a.u.id), [['Fresh', '+12025550112']])
  const { deleteAccount } = await import('../src/web/account.ts')
  await deleteAccount(b.u.id)
  assert.deepEqual(await kept(b.u.id), [])
})

test('Impulse can look a name up in them, for that person only', opts, async () => {
  const a = await person()
  const b = await person()
  await sync(a.token, [{ name: 'Meera Shah', phone: '+12025550111' }, { name: 'Meera (gym)', phone: '+12025550112' }, { name: 'Dev', phone: '+12025550113' }])
  await sync(b.token, [{ name: 'Meera Other', phone: '+12025550114' }])
  assert.deepEqual(await findInPhonebook(a.u.id, 'meera'), [{ name: 'Meera (gym)', phone: '+12025550112' }, { name: 'Meera Shah', phone: '+12025550111' }])
  assert.deepEqual(await findInPhonebook(a.u.id, '0113'), [{ name: 'Dev', phone: '+12025550113' }])
  assert.deepEqual(await findInPhonebook(a.u.id, '%'), [])
  assert.deepEqual(await findInPhonebook(a.u.id, ' '), [])
})

test("their contacts are in the copy of their data, and the guide names the list only when there is one", opts, async () => {
  const { peopleFiles } = await import('../src/export/tables.ts')
  const { readmeMd } = await import('../src/export/readme.ts')
  const { clock } = await import('../src/export/md.ts')
  const { u, token } = await person('Asha Rao', '+12025550101')
  const c = clock('America/New_York')
  assert.deepEqual((await peopleFiles(u, c)).map((f) => f.path), ['trusted-people.csv'])
  assert.ok(!readmeMd({ c, now: new Date(), files: ['lists/trusted-people.csv'], left: 0, gone: 0 } as never).includes('Contacts from your phone'))
  await sync(token, [{ name: 'Meera Shah', phone: '+12025550111' }])
  const files = await peopleFiles(u, c)
  assert.deepEqual(files.map((f) => f.path), ['trusted-people.csv', 'contacts-from-your-phone.csv'])
  const list = String(files[1]!.content)
  assert.ok(list.includes('Name,Number,Last read from your phone'))
  // A number is written so a spreadsheet reads it as text, as the export writes every number.
  assert.match(list, /Meera Shah,["']?'?\+12025550111/)
  const guide = readmeMd({ c, now: new Date(), files: ['lists/trusted-people.csv', 'lists/contacts-from-your-phone.csv'], left: 0, gone: 0 } as never)
  assert.ok(guide.includes('## Contacts from your phone') && guide.includes('lists/contacts-from-your-phone.csv'))
})

test('the day has a ceiling on numbers sent, however the batches are labelled', opts, async () => {
  // A client that says every batch belongs to a sync already started is never counted as starting one. What bounds
  // how many numbers an account can put to the test is the count of numbers themselves.
  const { u, token } = await person()
  process.env.IMPULSE_CONTACTS_PER_PERSON = '4'
  process.env.IMPULSE_CONTACT_SYNCS_PER_PERSON_PER_DAY = '2'
  try {
    await limited(async () => {
      const batch = (from: number) => Array.from({ length: 4 }, (_, i) => ({ name: `P${from + i}`, phone: `+120255502${String(from + i).padStart(2, '0')}` }))
      const send = (from: number) => post(token, '/api/contacts/sync', { contacts: batch(from), started: new Date().toISOString(), done: true })
      // Two syncs' worth of numbers in a day: 8 here.
      assert.equal((await send(0)).status, 200)
      assert.equal((await send(4)).status, 200)
      const third = await send(8)
      assert.equal(third.status, 429, 'the third replacement of the set is refused, though no batch said it started a sync')
      // What was refused was not kept, and what was there stays.
      assert.deepEqual((await kept(u.id)).map((r) => r[0]), ['P4', 'P5', 'P6', 'P7'])
      // An empty batch that only ends a sync costs nothing.
      assert.equal((await post(token, '/api/contacts/sync', { contacts: [], started: new Date().toISOString(), done: false })).status, 200)
      // Counted by the person: someone else is not slowed.
      const other = await person()
      assert.equal((await post(other.token, '/api/contacts/sync', { contacts: batch(20), done: true })).status, 200)
    })
  } finally {
    delete process.env.IMPULSE_CONTACTS_PER_PERSON
    delete process.env.IMPULSE_CONTACT_SYNCS_PER_PERSON_PER_DAY
  }
})

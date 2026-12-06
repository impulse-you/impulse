// Trusted people (R10): the Connections page and its links, requests and answers through the server, requests
// to someone who has not joined yet, the agent's tools for talking to a contact's Impulse, and the one-time
// suggestion to bring people in (R10.22).
import { api, codesSent, hasDb, opts, person, r2, reset, startServer, stopServer, stray, wa, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, messages, users, type User } from '../src/db/repo.ts'
import { accept, canTalk, connectLink, contacts, decline, findContact, linkOwner, messageAgent, newConnectLink, requestConnection, setGrant, setStatus, TRUSTED_ACCESS } from '../src/people/people.ts'
import { PEOPLE_AFTER_MS, peopleNudge, SAID, TRIES } from '../src/people/nudge.ts'
import { deleteAccount } from '../src/web/account.ts'
import { newDevice } from '../src/safety/device.ts'
import { allMainTools } from '../src/agent/turn.ts'
import { seal } from '../src/vault/kms.ts'
import { applyAnswer } from '../src/agent/answers.ts'

before(async () => {
  await startServer()
})
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => assert.deepEqual(stray, [], 'nothing reached a real service'))
after(async () => {
  await stopServer()
  if (hasDb) await closeDb()
})

const kinds = async (u: { id: string }) => (await events.take(u.id)).map((e) => e.kind)
const fresh = async (u: User) => (await users.byId(u.id))!
const tokenOf = (link: string) => link.split('/').pop()!
/** Two people who trust each other. */
async function pair() {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  await accept(b.u, (await requestConnection(a.u, b.u.phone)).connectionId!)
  await events.take(a.u.id)
  await events.take(b.u.id)
  return { a, b }
}
const tools = async (u: User) => Object.fromEntries((await allMainTools(u, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' })).map((t) => [t.name, t]))

// ---- The Connections page and its link ------------------------------------------------------------------

test('a person’s connect link names them before sign-in, sends them a request after it, and stops working when replaced', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  assert.equal((await api('/api/connections')).status, 401)
  const page = await api('/api/connections', { cookie: a.cookie })
  assert.deepEqual([page.data.contacts, page.data.connectionsOn], [[], true])
  const token = tokenOf(page.data.link)
  assert.equal(tokenOf(await connectLink(a.u.id)), token, 'the same link until it is replaced')
  assert.deepEqual((await api(`/api/c/${token}`)).data, { name: 'Asha Rao', self: false })
  assert.deepEqual((await api(`/api/c/${token}`, { cookie: a.cookie })).data, { name: 'Asha Rao', self: true })
  assert.equal((await api(`/api/c/${token}`, { body: {} })).status, 401, 'sending a request needs sign-in')
  const own = await api(`/api/c/${token}`, { cookie: a.cookie, body: {} })
  assert.deepEqual([own.status, own.data.error], [400, 'This is your own link.'])
  assert.equal((await api(`/api/c/${token}`, { cookie: b.cookie, body: {} })).status, 200)
  const [ev] = await events.take(a.u.id)
  assert.deepEqual([ev!.kind, (ev!.payload as { fromName: string }).fromName], ['connection_request', 'Vikram Rao'])
  assert.equal((await contacts(a.u))[0]!.status, 'pending_mine')
  assert.equal((await contacts(b.u))[0]!.status, 'pending_theirs')
  // A new link: the old one is dead.
  const next = await api('/api/connections/new-link', { cookie: a.cookie, body: {} })
  assert.notEqual(tokenOf(next.data.link), token)
  assert.deepEqual([(await api(`/api/c/${token}`)).status, (await api(`/api/c/${token}`)).data.error], [404, 'This link has expired.'])
  assert.equal((await api(`/api/c/${token}`, { cookie: b.cookie, body: {} })).status, 410)
  assert.equal(await linkOwner(token), undefined)
  assert.equal((await linkOwner(tokenOf(next.data.link)))!.id, a.u.id)
  assert.equal((await api('/api/connections/new-link', { body: {} })).status, 401)
})

test('only the person a request was sent to can answer it, from the Connections page', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  const c = await person({ name: 'Cyrus' })
  const r = await requestConnection(a.u, b.u.phone)
  for (const who of [a, c]) {
    const no = await api(`/api/connections/${r.connectionId}/accept`, { cookie: who.cookie, body: {} })
    assert.deepEqual([no.status, no.data.error], [400, 'No such request.'])
    assert.equal((await api(`/api/connections/${r.connectionId}/decline`, { cookie: who.cookie, body: {} })).status, 400)
  }
  assert.equal(await canTalk(a.u, b.u), false)
  assert.equal((await api(`/api/connections/${r.connectionId}/accept`, { body: {} })).status, 401)
  assert.equal((await api(`/api/connections/${r.connectionId}/accept`, { cookie: b.cookie, body: {} })).status, 200)
  assert.equal(await canTalk(a.u, b.u), true)
  assert.deepEqual(await kinds(a.u), ['connection_accepted'])
  assert.deepEqual((await api('/api/connections', { cookie: b.cookie })).data.contacts.map((x: { name: string; status: string; myGrant: string }) => [x.name, x.status, x.myGrant]), [['Asha Rao', 'active', TRUSTED_ACCESS.text]])
  const bad = await api(`/api/connections/${r.connectionId}/promote`, { cookie: b.cookie, body: {} })
  assert.deepEqual([bad.status, bad.data.error], [400, 'Unknown action.'])
  // Remove, then take back; block, then unblock: each is only the person's own side.
  assert.equal((await api(`/api/connections/x/remove`, { cookie: b.cookie, body: { userId: a.u.id } })).status, 200)
  assert.equal(await canTalk(a.u, b.u), false)
  assert.deepEqual(await contacts(b.u), [], 'gone from their page')
  await api(`/api/connections/x/unblock`, { cookie: b.cookie, body: { userId: a.u.id } })
  assert.equal(await canTalk(a.u, b.u), true)
  await api(`/api/connections/x/block`, { cookie: b.cookie, body: { userId: a.u.id } })
  assert.equal((await contacts(b.u))[0]!.status, 'blocked')
  assert.equal(await canTalk(a.u, b.u), false)
  // Declining.
  const d = await requestConnection(c.u, b.u.phone)
  assert.equal((await api(`/api/connections/${d.connectionId}/decline`, { cookie: b.cookie, body: {} })).status, 200)
  assert.equal((await q<{ status: string }>(`SELECT status FROM connections WHERE id = $1`, [d.connectionId]))[0]!.status, 'declined')
  assert.ok(!(await contacts(b.u)).some((x) => x.userId === c.u.id))
  await assert.rejects(accept(b.u, d.connectionId!), /No such request/, 'a declined request cannot be accepted later')
})

test('declining with a block stops that person asking again, without telling them', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  const r = await requestConnection(a.u, b.u.phone)
  await events.take(b.u.id)
  await decline(b.u, r.connectionId!, true)
  assert.deepEqual(await requestConnection(a.u, b.u.phone), { status: 'sent' })
  assert.deepEqual(await kinds(b.u), [])
  assert.equal((await contacts(b.u))[0]!.status, 'blocked')
  await assert.rejects(decline(a.u, r.connectionId!), /No such request/)
})

test('asking someone who already asked you connects you both at once', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  await requestConnection(a.u, b.u.phone)
  await events.take(b.u.id)
  const back = await requestConnection(b.u, a.u.phone)
  assert.equal(back.status, 'sent')
  assert.equal(await canTalk(a.u, b.u), true)
  const [told] = await events.take(b.u.id)
  assert.deepEqual([told!.kind, (told!.payload as { byUserId: string }).byUserId], ['connection_accepted', a.u.id], 'the one who asked second hears it is done')
  assert.equal((await requestConnection(a.u, b.u.phone)).status, 'already')
  await assert.rejects(requestConnection(a.u, a.u.phone), /your own number/)
})

test('the first to ask hears when the other’s own request completes the link', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  await requestConnection(a.u, b.u.phone)
  await events.take(b.u.id)
  await requestConnection(b.u, a.u.phone)
  const told = (await events.take(a.u.id)).filter((e) => e.kind === 'connection_accepted')
  assert.deepEqual(told.map((e) => (e.payload as { byName: string }).byName), ['Vikram Rao'], 'once, naming who completed it')
})

test('a request to a number not on Impulse reaches that person when they sign up through the sign-in page', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const phone = '+12025550777'
  const r = await requestConnection(a.u, phone)
  assert.equal(r.status, 'invite')
  assert.equal(tokenOf(r.inviteLink!), tokenOf(await connectLink(a.u.id)), 'the invite is their own connect link')
  const ask = await api('/api/auth/code', { body: { phone, turnstile: 'ok' }, headers: { 'x-real-ip': '198.51.100.7', cookie: `imp_d=${newDevice(Date.now() - 60_000)}` } })
  assert.equal(ask.status, 200)
  const joined = await api('/api/auth/verify', { body: { phone, code: codesSent.at(-1)!.code }, headers: { 'x-real-ip': '198.51.100.7' } })
  assert.equal(joined.data.isNew, true)
  const b = (await users.byPhone(phone))!
  const [ev] = await events.take(b.id)
  assert.deepEqual([ev!.kind, (ev!.payload as { connectionId: string }).connectionId, (ev!.payload as { fromName: string }).fromName], ['connection_request', r.connectionId, 'Asha Rao'])
  assert.deepEqual((await contacts(b)).map((c) => [c.name, c.status]), [['Asha Rao', 'pending_mine']])
  await accept(b, r.connectionId!)
  assert.equal(await canTalk(await fresh(a.u), b), true)
  // Someone else joining later does not get it.
  assert.equal((await q(`SELECT 1 FROM connections WHERE to_phone = $1 AND to_user_id IS NULL`, [phone])).length, 0)
})

test('a deleted person is no longer in anyone’s contacts, and a request to their old number is an invite', opts, async () => {
  const { a, b } = await pair()
  await deleteAccount(b.u.id)
  assert.deepEqual(await contacts(a.u), [])
  assert.equal((await requestConnection(a.u, b.u.phone)).status, 'invite')
})

test('a deleted person’s connect link no longer answers', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person()
  const token = tokenOf(await connectLink(a.u.id))
  await deleteAccount(a.u.id)
  assert.equal((await api(`/api/c/${token}`)).status, 404)
  assert.equal((await api(`/api/c/${token}`, { cookie: b.cookie, body: {} })).status, 410)
  // An account deleted before deletion erased its links still has one: it does not answer either.
  await q(`INSERT INTO connect_links (token, user_id) VALUES ($1, $2)`, [token, a.u.id])
  assert.equal((await api(`/api/c/${token}`)).status, 404)
  assert.equal((await api(`/api/c/${token}`, { cookie: b.cookie, body: {} })).status, 410)
  assert.equal((await q(`SELECT 1 FROM connections WHERE from_user_id = $1`, [b.u.id])).length, 0, 'no request is made to the tombstone')
})

test('connection requests are rationed per person, not across everyone', opts, async () => {
  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_CONNECTION_REQUESTS_PER_PERSON_PER_DAY = '1'
  try {
    const a = await person()
    const b = await person()
    const ta = await tools(a.u)
    const tb = await tools(b.u)
    assert.match(String(await ta.connect_person!.run({ phone: '+12025550781' })), /don't use Impulse yet/)
    assert.match(String(await ta.connect_person!.run({ phone: '+12025550782' })), /^Not sent: today's limit of 1/)
    assert.match(String(await tb.connect_person!.run({ phone: '+12025550782' })), /don't use Impulse yet/, 'someone else still can')
    process.env.IMPULSE_CONNECTION_REQUESTS_PER_PERSON_PER_DAY = '5'
    assert.equal(await tb.connect_person!.run({ phone: a.u.phone, name: 'Asha' }), 'Request sent. Their Impulse will ask them; you will hear when they accept.')
    assert.equal(await tb.connect_person!.run({ phone: a.u.phone }), 'Already connected or requested.')
  } finally {
    delete process.env.IMPULSE_CONNECTION_REQUESTS_PER_PERSON_PER_DAY
    process.env.IMPULSE_LIMITS = '0'
  }
})

// ---- The agent's tools ----------------------------------------------------------------------------------

test('the agent answers a request the person decided on, and lists who they are connected with', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  const c = await person({ name: 'Cyrus' })
  const tb = await tools(b.u)
  const r1 = await requestConnection(a.u, b.u.phone)
  const r2c = await requestConnection(c.u, b.u.phone)
  const listed = String(await tb.list_contacts!.run({}))
  assert.match(listed, new RegExp(`- Asha Rao \\(\\${a.u.phone}\\): pending_mine; they may see: nothing yet; you may see: nothing yet \\[request id ${r1.connectionId}\\]`))
  assert.match(String(await tb.answer_connection_request!.run({ request_id: r1.connectionId!, decision: 'accept' })), /^Connected\. While the two of them are coordinating/)
  assert.equal(await canTalk(a.u, b.u), true)
  assert.equal(await tb.answer_connection_request!.run({ request_id: r2c.connectionId!, decision: 'block' }), 'Done.')
  assert.equal((await contacts(b.u)).find((x) => x.userId === c.u.id)!.status, 'blocked')
  assert.match(String(await tb.list_contacts!.run({})), /Asha Rao .*: active; they may see: Only while/)
  assert.equal(await (await tools(c.u)).list_contacts!.run({}), 'No connections yet.')
  assert.match(String(await tb.connect_link!.run({})), /\/c\/[\w-]+$/)
})

test('agents message each other only while both trust each other; replies under a permission and refusals are reported to the owner', opts, async () => {
  const { a, b } = await pair()
  await identities.upsert(b.u.id, 'whatsapp', b.u.phone)
  await users.touch(b.u.id, 'user') // inside WhatsApp's 24 hours
  const ta = await tools(a.u)
  const tb = await tools(await fresh(b.u))
  const sent = String(await ta.message_contact!.run({ person: 'Vikram', message: 'Is Vikram free on Saturday?' }))
  const id = /^Sent \(message ([\w-]+)\)\.$/.exec(sent)![1]!
  const [ev] = await events.take(b.u.id)
  assert.deepEqual([ev!.kind, (ev!.payload as { messageId: string }).messageId, (ev!.payload as { grant: string }).grant], ['agent_message', id, TRUSTED_ACCESS.text])
  assert.equal(await tb.reply_to_contact!.run({ person: 'Asha', message: 'Free after 6.', in_reply_to: id, uses_permission: 'your free times on Saturday' }), 'Replied.')
  assert.match(wa.transcript(b.u.phone).join('\n'), /shared your free times on Saturday with Asha's Impulse/)
  assert.equal(await tb.refuse_contact_request!.run({ person: 'Asha', what: 'your bank balance' }), 'Refused and reported.')
  assert.match(wa.transcript(b.u.phone).join('\n'), /Asha's Impulse asked for your bank balance/)
  const [refusal] = await events.take(a.u.id).then((e) => e.filter((x) => x.kind === 'agent_message').slice(-1))
  assert.match((refusal!.payload as { body: string }).body, /^Sorry, I can't share that\. It's outside what Vikram allowed/)
  await assert.rejects(ta.message_contact!.run({ person: 'Nobody' }) as Promise<unknown>, /No connection called "Nobody"/)
  // Paused by one of them: no more messages either way.
  await users.update(b.u.id, { connectionsOn: false })
  await assert.rejects(messageAgent(a.u, await fresh(b.u), 'still there?'), /not connected, or one of you paused/)
  // Access narrowed in plain language is what the other side is told from then on.
  await users.update(b.u.id, { connectionsOn: true })
  assert.match(String(await tb.set_access!.run({ person: 'Asha', access: 'Nothing for now', categories: [] })), /^Saved\./)
  await messageAgent(a.u, await fresh(b.u), 'hello')
  assert.equal(((await events.take(b.u.id)).at(-1)!.payload as { grant: string }).grant, 'Nothing for now')
  assert.match(String(await tb.remove_contact!.run({ person: 'Asha', block: true })), /^Blocked: Asha Rao's Impulse/)
  assert.equal(await canTalk(a.u, await fresh(b.u)), false)
  await assert.rejects(setGrant(b.u, a.u.id, 'all of it'), /not connected with them yet/)
  await setStatus(a.u, b.u.id, 'revoked')
  await assert.rejects((await tools(a.u)).message_contact!.run({ person: 'Vikram', message: 'hi' }) as Promise<unknown>, /No connection called "Vikram"/, 'a removed contact is not found')
})

test('a file sent to a contact’s Impulse is sealed for that pair, and opens only for its recipient', opts, async () => {
  const { a, b } = await pair()
  const c = await person({ name: 'Cyrus' })
  r2.set(`shots/${a.u.id}/ticket.pdf`, { data: new TextEncoder().encode('%PDF ticket'), type: 'application/pdf', meta: {} })
  const ta = await tools(a.u)
  // It goes only with their yes to that file (decency.test.ts has the rest): asked on WhatsApp, where they just wrote.
  await identities.upsert(a.u.id, 'whatsapp', a.u.phone)
  await users.touch(a.u.id, 'user')
  const ask = String(await ta.send_file_to_contact!.run({ person: 'Vikram', file_key: `shots/${a.u.id}/ticket.pdf`, note: 'The train ticket' }))
  const approval = /approval_id (\S+)\./.exec(ask)![1]!
  await applyAnswer(approval, true)
  assert.equal(await ta.send_file_to_contact!.run({ person: 'Vikram', file_key: `shots/${a.u.id}/ticket.pdf`, note: 'The train ticket', approval_id: approval }), 'Sent, encrypted for them.')
  const [stored] = [...r2.entries()].filter(([k]) => k.startsWith(`shared/${a.u.id}/${b.u.id}/`))
  assert.ok(stored, 'kept under the pair’s own prefix')
  assert.ok(!new TextDecoder('latin1').decode(stored![1].data).includes('%PDF ticket'), 'not in the clear')
  const [msg] = (await events.take(b.u.id)).filter((e) => e.kind === 'agent_message')
  const messageId = (msg!.payload as { messageId: string }).messageId
  assert.equal((msg!.payload as { hasFile: boolean }).hasFile, true)
  assert.match((msg!.payload as { body: string }).body, /^The train ticket \(shared with Asha permission\)$/)
  const opened = String(await (await tools(b.u)).open_contact_file!.run({ message_id: messageId }))
  const key = decodeURIComponent(/\/m\/([^?]+)\?s=/.exec(opened)![1]!)
  assert.ok(key.startsWith(`files/${b.u.id}/received/`) && key.endsWith('-ticket.pdf'))
  assert.equal(new TextDecoder().decode(r2.get(key)!.data), '%PDF ticket')
  // Not for anyone else, and not for the sender either.
  await assert.rejects((await tools(c.u)).open_contact_file!.run({ message_id: messageId }) as Promise<unknown>, /No file in that message/)
  await assert.rejects(ta.open_contact_file!.run({ message_id: messageId }) as Promise<unknown>, /No file in that message/)
  await assert.rejects(ta.send_file_to_contact!.run({ person: 'Vikram', file_key: `shots/${a.u.id}/none.pdf` }) as Promise<unknown>, /No such file/)
  // Sealed for the pair: the same bytes under another pair's name do not open.
  r2.set(stored![0], { ...stored![1], data: await seal({ data: 'eA==', type: 'text/plain', name: 'x' }, `share:${c.u.id}:${b.u.id}`) })
  await assert.rejects((await tools(b.u)).open_contact_file!.run({ message_id: messageId }) as Promise<unknown>)
  r2.delete(stored![0])
  await assert.rejects((await tools(b.u)).open_contact_file!.run({ message_id: messageId }) as Promise<unknown>, /The file is gone/)
})

test('a contact is found by name or number, the exact name first', opts, async () => {
  const { a, b } = await pair()
  const c = await person({ name: 'Vikram Shah' })
  await accept(c.u, (await requestConnection(a.u, c.u.phone)).connectionId!)
  assert.equal((await findContact(a.u, 'vikram shah'))!.userId, c.u.id)
  assert.equal((await findContact(a.u, b.u.phone.slice(-10)))!.userId, b.u.id)
  assert.equal((await findContact(a.u, 'Vik'))!.name.startsWith('Vikram'), true)
  assert.equal((await findContact(a.u, 'Shah'))!.userId, c.u.id)
  assert.equal(await findContact(a.u, 'Zed'), undefined)
})

// ---- The suggestion to bring people in ---------------------------------------------------------------------

test('Impulse suggests bringing people in once: to someone a few days in, who has asked for something, has nobody yet, and wrote today', opts, async () => {
  const { u } = await person({ name: 'Mira' })
  const now = new Date()
  const set = (sql: string, ...v: unknown[]) => q(`UPDATE users SET ${sql} WHERE id = $1`, [u.id, ...v])
  await set(`created_at = $2, last_user_msg_at = $3`, new Date(now.getTime() - PEOPLE_AFTER_MS - 3600_000), new Date(now.getTime() - 3600_000))
  const said = async () => peopleNudge(await fresh(u), now)
  assert.equal(await said(), undefined, 'not before they have asked Impulse to do anything')
  await q(`INSERT INTO tasks (id, user_id, title, status) VALUES (gen_random_uuid(), $1, 'Book', 'done')`, [u.id])
  const text = (await said())!
  const link = await connectLink(u.id)
  assert.ok(text.startsWith('Tell them, once and lightly (start with "btw")'))
  assert.ok(text.endsWith(`on its own line after a blank line: ${link}`))
  // Not too soon, not when they have not written today, not with connections paused.
  await set(`created_at = now() - interval '1 day'`)
  assert.equal(await said(), undefined)
  await set(`created_at = $2`, new Date(now.getTime() - PEOPLE_AFTER_MS - 3600_000))
  await set(`last_user_msg_at = $2`, new Date(now.getTime() - 21 * 3600_000))
  assert.equal(await said(), undefined)
  await set(`last_user_msg_at = $2`, new Date(now.getTime() - 3600_000))
  await set(`connections_on = false`)
  assert.equal(await said(), undefined)
  await set(`connections_on = true`)
  // Tried: at most once a day, three times in all.
  await events.add(u.id, 'initiative', { kind: 'people' })
  assert.equal(await said(), undefined, 'tried within the day')
  await q(`UPDATE events SET created_at = now() - interval '25 hours' WHERE user_id = $1 AND kind = 'initiative'`, [u.id])
  assert.ok(await said(), 'a day later, again')
  for (let i = 1; i < TRIES; i++) await events.add(u.id, 'initiative', { kind: 'people' })
  await q(`UPDATE events SET created_at = now() - interval '25 hours' WHERE user_id = $1 AND kind = 'initiative'`, [u.id])
  assert.equal(await said(), undefined, 'three tries in all')
  await q(`DELETE FROM events WHERE user_id = $1`, [u.id])
  // Once it reached them, never again.
  await messages.add({ userId: u.id, groupId: null, channel: 'whatsapp', direction: 'out', providerId: 'o1', replyTo: null, kind: 'text', body: `btw ...\n\n${link}`, meta: null, taskId: null })
  assert.equal(await said(), undefined)
  assert.deepEqual((await q<{ kind: string }>(`SELECT kind FROM events WHERE user_id = $1`, [u.id])).map((r) => r.kind), [SAID])
  await q(`DELETE FROM messages WHERE user_id = $1`, [u.id])
  assert.equal(await said(), undefined, 'the note keeps it said')
  // Nor to someone who already has a connection or a request.
  const other = await person()
  await q(`UPDATE users SET created_at = $2, last_user_msg_at = $3 WHERE id = $1`, [other.u.id, new Date(now.getTime() - PEOPLE_AFTER_MS - 3600_000), new Date(now.getTime() - 3600_000)])
  await q(`INSERT INTO tasks (id, user_id, title, status) VALUES (gen_random_uuid(), $1, 'Book', 'done')`, [other.u.id])
  assert.ok(await peopleNudge(await fresh(other.u), now))
  await requestConnection(other.u, '+12025550799')
  assert.equal(await peopleNudge(await fresh(other.u), now), undefined)
})

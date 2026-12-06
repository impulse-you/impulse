// Account changes and deletion (R14.4, R14.5), the account endpoints of Settings, the owner's dashboard, and the
// rule under all of them: one person can never read or change another's account.
import { api, failingDeletes, fakeDist, hasDb, opts, person, r2, reset, rows, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, identities, jobs, memory, messages, users } from '../src/db/repo.ts'
import { vault } from '../src/vault/vault.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { createLink, findLink } from '../src/agent/links.ts'
import { pages } from '../src/pages/pages.ts'
import { accept, connectLink, messageAgent, requestConnection } from '../src/people/people.ts'
import { deleteAccount, deleteImportedData, eraseJob, updateAccount } from '../src/web/account.ts'
import { cleanupDeleted } from '../src/web/cleanup.ts'
import { config } from '../src/config.ts'
import { forgetNumbers, providers } from '../src/gateway/numbers.ts'
import { meData } from '../src/web/boot.ts'

before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  delete process.env.IMPULSE_ADMIN_PHONES
  if (hasDb) await wipe()
})
afterEach(() => assert.deepEqual(stray, [], 'nothing reached a real service'))
after(async () => {
  delete process.env.IMPULSE_ADMIN_PHONES
  await stopServer()
  if (hasDb) await closeDb()
})

/** What a person who has used Impulse for a while has: something in most places an account reaches. */
async function lived(who: Awaited<ReturnType<typeof person>>) {
  const id = who.u.id
  await memory.add(id, 'fact', 'Allergic to peanuts')
  await memory.add(id, 'observation', 'Flight to Goa on 12 Dec', 'google')
  const m = await messages.add({ userId: id, groupId: null, channel: 'whatsapp', direction: 'in', providerId: `wa-${id}`, replyTo: null, kind: 'text', body: 'book a table', meta: null, taskId: null })
  await vault.add(id, 'login', 'Site', { username: 'a', password: 'secret-1' })
  await saveTokens(id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  await identities.upsert(id, 'whatsapp', who.u.phone)
  await events.add(id, 'note', {})
  await jobs.add('observe', id, { provider: 'google' })
  await createLink(id, 'login', {})
  await q(`INSERT INTO questions (id, user_id, message_id, thread_key, text) VALUES (gen_random_uuid(), $1, $2, 'whatsapp', 'Which day?')`, [id, m])
  await q(`INSERT INTO tasks (id, user_id, title, status) VALUES (gen_random_uuid(), $1, 'Book', 'done')`, [id])
  await q(`INSERT INTO open_loops (id, user_id, about, need) VALUES (gen_random_uuid(), $1, 'dentist', 'a reply')`, [id])
  await q(`INSERT INTO schedules (id, user_id, kind, title) VALUES (gen_random_uuid(), $1, 'reminder', 'Call mum')`, [id])
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), $1, 'm', 'main:reply', 1, 1, 0, 0, 0.1)`, [id])
  await q(`INSERT INTO sandboxes (id, user_id, kind) VALUES ($2, $1, 'browser')`, [id, `sbx-${id}`])
  const page = await pages.create(id, 'Trip', '<p>x</p>')
  r2.set(`profiles/${id}.tgz`, { data: new Uint8Array([1]), type: 'application/gzip', meta: {} })
  r2.set(`inbound/${id}/photo.jpg`, { data: new Uint8Array([2]), type: 'image/jpeg', meta: {} })
  for (const kind of ['files', 'shots', 'voice', 'images', 'previews', 'exports']) r2.set(`${kind}/${id}/kept`, { data: new Uint8Array([3]), type: 'application/octet-stream', meta: {} })
  // The timeline, browser use, exports, a confirm code, a batched model call, and copies of Google mail and calendar.
  const [{ id: connector }] = await q<{ id: string }>(`SELECT id FROM connectors WHERE user_id = $1 AND provider = 'google'`, [id])
  await q(`INSERT INTO days (user_id, day, text) VALUES ($1, '2026-12-05', '- 09:10 on WhatsApp, asked for a table')`, [id])
  await q(`INSERT INTO browser_sessions (id, user_id, title) VALUES (gen_random_uuid(), $1, 'Book a table')`, [id])
  await q(`INSERT INTO exports (id, user_id, status, r2_key) VALUES (gen_random_uuid(), $1, 'ready', $2)`, [id, `exports/${id}/kept`])
  await q(`INSERT INTO confirm_codes (user_id, purpose, code_hash, expires_at, via) VALUES ($1, 'export', 'h', now() + interval '10 minutes', 'whatsapp')`, [id])
  await q(`INSERT INTO batch_calls (id, user_id, purpose, request, then_kind, then_payload) VALUES (gen_random_uuid(), $1, 'profile', '{}', 'profile_write', '{}')`, [id])
  await q(`INSERT INTO google_mail (connector_id, user_id, account, message_id, thread_id, at, sender, subject) VALUES ($1, $2, 'me@gmail.com', 'm1', 't1', now(), 'a@b.com', 'Hello')`, [connector, id])
  await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, title, status, updated) VALUES ($1, $2, 'me@gmail.com', 'e1', now(), now() + interval '1 hour', 'Dentist', 'confirmed', now())`, [connector, id])
  await q(`INSERT INTO google_watches (connector_id, kind, cursor) VALUES ($1, 'gmail', '1')`, [connector])
  return { page, connector }
}

test('deleting an account erases what Impulse holds about the person, and nothing of anyone else’s', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  const mine = await lived(a)
  const { page } = mine
  const theirs = await lived(b)
  await users.update(a.u.id, { signupPlace: 'Springfield, Illinois, US' })
  await deleteAccount(a.u.id)
  for (const table of ['messages', 'questions', 'events', 'jobs', 'secure_links', 'sandboxes', 'spend', 'identities', 'sessions', 'vault_items', 'tasks', 'open_loops', 'schedules', 'pages', 'memory_notes', 'connectors',
    'days', 'browser_sessions', 'exports', 'confirm_codes', 'batch_calls', 'google_mail', 'google_events']) {
    assert.equal(await rows(table, a.u.id), 0, `${table}: theirs are gone`)
    assert.ok((await rows(table, b.u.id)) > 0, `${table}: someone else’s stay`)
  }
  const watches = async (connector: string) => (await q(`SELECT 1 FROM google_watches WHERE connector_id = $1`, [connector])).length
  assert.deepEqual([await watches(mine.connector), await watches(theirs.connector)], [0, 1], 'their Google watches go with their accounts, nobody else’s')
  assert.ok(!r2.has(`pages/${page.id}.html`) && !r2.has(`profiles/${a.u.id}.tgz`) && !r2.has(`inbound/${a.u.id}/photo.jpg`), 'their stored files are gone')
  assert.ok(r2.has(`pages/${theirs.page.id}.html`) && r2.has(`profiles/${b.u.id}.tgz`) && r2.has(`inbound/${b.u.id}/photo.jpg`), 'and nobody else’s')
  for (const kind of ['files', 'shots', 'voice', 'images', 'previews', 'exports']) assert.deepEqual([r2.has(`${kind}/${a.u.id}/kept`), r2.has(`${kind}/${b.u.id}/kept`)], [false, true], `${kind}: theirs are gone, nobody else’s`)
  const tomb = (await users.byId(a.u.id))!
  assert.deepEqual([tomb.status, tomb.phone, tomb.name, tomb.email, tomb.agentEmail, tomb.birthDate], ['deleted', `deleted:${a.u.id}`, null, null, null, null], 'only a tombstone stays, without the number')
  assert.equal(tomb.signupPlace, null, 'nor the place they signed up from')
  assert.equal(await users.byPhone(a.u.phone), undefined, 'the number is free to sign up again')
  assert.equal((await users.byId(b.u.id))!.status, 'active')
})

test('deleting an account that fails part way still deletes it at once, and the erase finishes later, once', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  await lived(a)
  await lived(b)
  await identities.upsert(a.u.id, 'telegram', 'tg-asha')
  // A message of theirs still waiting to be handled, kept under their chat rather than their id.
  await q(`INSERT INTO jobs (id, kind, user_id, payload) VALUES (gen_random_uuid(), 'inbound', $1, '{}')`, [`in:whatsapp:${a.u.phone}`])
  // Erasing their tasks fails the first time (the database went away for a moment).
  await q(`CREATE SEQUENCE IF NOT EXISTS erase_fails`)
  await q(`CREATE OR REPLACE FUNCTION erase_fails() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF OLD.user_id = '${a.u.id}' AND nextval('erase_fails') = 1 THEN RAISE EXCEPTION 'database went away'; END IF; RETURN OLD; END $$`)
  await q(`CREATE TRIGGER erase_fails BEFORE DELETE ON tasks FOR EACH ROW EXECUTE FUNCTION erase_fails()`)
  try {
    const r = await api('/api/me/delete', { cookie: a.cookie, body: { confirm: 'DELETE' } })
    assert.equal(r.status, 200, 'the person is told it is deleted')
    // Deleted at once: the tombstone, signed out everywhere, the number free, nothing left that answers for them.
    const tomb = (await users.byId(a.u.id))!
    assert.deepEqual([tomb.status, tomb.phone, tomb.name], ['deleted', `deleted:${a.u.id}`, null])
    assert.equal(await rows('sessions', a.u.id), 0)
    assert.equal(await rows('identities', a.u.id), 0, 'a message from their number reaches nobody, and the number can sign up afresh')
    assert.equal((await q(`SELECT 1 FROM jobs WHERE kind = 'inbound' AND user_id = $1`, [`in:whatsapp:${a.u.phone}`])).length, 0)
    // The rest is erased by a job, which a worker runs again after the failure.
    const [erase] = await q<{ id: string; payload: { userId: string }; user_id: string | null }>(`SELECT id, payload, user_id FROM jobs WHERE kind = 'erase_account' AND done_at IS NULL`)
    assert.deepEqual([erase!.payload.userId, erase!.user_id], [a.u.id, null], 'kept apart from their own jobs, which the erase deletes')
    await q(`UPDATE jobs SET run_at = now() WHERE id = $1`, [erase!.id])
    const { runJob } = await import('../src/worker.ts')
    const [job] = await q<Record<string, any>>(`UPDATE jobs SET locked_at = now(), locked_by = 'test', attempts = attempts + 1 WHERE id = $1 RETURNING id, kind, user_id AS "userId", payload, attempts, locked_by AS holder`, [erase!.id])
    await runJob(job as never)
    for (const table of ['messages', 'tasks', 'vault_items', 'memory_notes', 'connectors', 'pages', 'schedules']) {
      assert.equal(await rows(table, a.u.id), 0, `${table}: theirs are gone`)
      assert.ok((await rows(table, b.u.id)) > 0, `${table}: someone else’s stay`)
    }
    assert.ok((await q(`SELECT done_at FROM jobs WHERE id = $1`, [erase!.id]))[0]!.done_at, 'the erase is done')
    assert.equal((await users.byId(b.u.id))!.status, 'active')
  } finally {
    await q(`DROP TRIGGER IF EXISTS erase_fails ON tasks`)
  }
})

test('a storage failure during an erase keeps its job, with nothing of the person readable meanwhile, and the next run finishes it', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  await lived(a)
  // Storage refuses to delete two of their folders this time.
  failingDeletes.add(`inbound/${a.u.id}/`).add(`shots/${a.u.id}/`)
  const r = await api('/api/me/delete', { cookie: a.cookie, body: { confirm: 'DELETE' } })
  assert.equal(r.status, 200, 'the person is told it is deleted')
  // Every row went first, so nothing of theirs can be read while the files wait.
  for (const table of ['messages', 'tasks', 'vault_items', 'memory_notes', 'connectors', 'pages', 'schedules', 'days']) assert.equal(await rows(table, a.u.id), 0, table)
  // Past the failed key, the rest of the folder and every other folder went.
  assert.deepEqual([...r2.keys()].filter((k) => k.includes(a.u.id)).sort(), [`inbound/${a.u.id}/photo.jpg`, `shots/${a.u.id}/kept`])
  const [erase] = await q<{ id: string }>(`SELECT id FROM jobs WHERE kind = 'erase_account' AND done_at IS NULL`)
  assert.ok(erase, 'its job is kept, to run again')
  // A run that fails again, not yet the last: it fails, so the worker tries again, and nobody is alerted yet.
  const said: string[] = []
  const log = console.error
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '))
  try {
    await assert.rejects(eraseJob({ userId: a.u.id }, 1), /2 stored folder\(s\) were not removed/)
    assert.deepEqual(said.filter((x) => x.startsWith('[alert]')), [])
    // Its last try: the owner is told how many folders are left, never their names.
    await assert.rejects(eraseJob({ userId: a.u.id }, 5))
    const alert = said.find((x) => x.startsWith('[alert]'))
    assert.match(alert ?? '', /An account erase left 2 stored folder\(s\) after its last try/)
    assert.ok(!alert!.includes(a.u.id), 'no name of a folder or a person')
  } finally {
    console.error = log
  }
  // Storage works again: the next run finishes, and nothing of theirs is stored.
  failingDeletes.clear()
  await eraseJob({ userId: a.u.id }, 2)
  assert.deepEqual([...r2.keys()].filter((k) => k.includes(a.u.id)), [])
})

test('a file someone shared with the erased person is removed with the erase, retried like the rest when storage fails', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  await lived(a)
  // Vikram sent Asha a file: it is kept under Vikram's folder, found only by the message that carried it.
  const key = `shared/${b.u.id}/${a.u.id}/menu`
  r2.set(key, { data: new Uint8Array([9]), type: 'application/octet-stream', meta: {} })
  await q(`INSERT INTO agent_messages (id, from_user_id, to_user_id, body, file_key) VALUES (gen_random_uuid()::text, $1, $2, 'The menu', $3)`, [b.u.id, a.u.id, key])
  failingDeletes.add(key)
  const r = await api('/api/me/delete', { cookie: a.cookie, body: { confirm: 'DELETE' } })
  assert.equal(r.status, 200)
  assert.equal(await rows('agent_messages', a.u.id, 'to_user_id'), 0, 'the message that named it is gone')
  assert.ok(r2.has(key), 'storage refused this time')
  const [erase] = await q<{ payload: { shared?: string[] } }>(`SELECT payload FROM jobs WHERE kind = 'erase_account' AND done_at IS NULL AND run_at < now() + interval '30 minutes'`)
  assert.deepEqual(erase!.payload.shared, [key], 'its key rides in the job, since no row names it any more')
  failingDeletes.clear()
  await eraseJob(erase!.payload, 2)
  assert.ok(!r2.has(key))
})

test('an erase is run again an hour and a day later, so what a turn or task wrote after it is swept too', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  await lived(a)
  const r = await api('/api/me/delete', { cookie: a.cookie, body: { confirm: 'DELETE' } })
  assert.equal(r.status, 200)
  const later = await q<{ id: string; payload: { userId: string }; minutes: number }>(`SELECT id, payload, round(extract(epoch from run_at - now()) / 60)::int AS minutes FROM jobs WHERE kind = 'erase_account' AND done_at IS NULL ORDER BY run_at`)
  assert.deepEqual(later.map((j) => [j.id, j.minutes]), [[`erase:${a.u.id}:hour`, 60], [`erase:${a.u.id}:day`, 1440]])
  // A reply that was running writes a note after the erase.
  await q(`INSERT INTO memory_notes (id, user_id, kind, text) VALUES (gen_random_uuid()::text, $1, 'fact', 'Said while the erase ran')`, [a.u.id])
  await eraseJob(later[0]!.payload, 1)
  assert.equal(await rows('memory_notes', a.u.id), 0)
  // With nothing left, a rerun finds nothing and changes nothing.
  await eraseJob(later[1]!.payload, 1)
  assert.equal(await rows('memory_notes', a.u.id), 0)
})

test('an account whose erase never finished is found and erased by the clean-up', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  await lived(a)
  await q(`CREATE OR REPLACE FUNCTION erase_never() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'database went away'; END $$`)
  await q(`CREATE TRIGGER erase_never BEFORE DELETE ON tasks FOR EACH ROW EXECUTE FUNCTION erase_never()`)
  try {
    await deleteAccount(a.u.id)
  } finally {
    await q(`DROP TRIGGER IF EXISTS erase_never ON tasks`)
  }
  assert.equal((await users.byId(a.u.id))!.status, 'deleted')
  assert.ok((await rows('tasks', a.u.id)) > 0)
  const done = await cleanupDeleted(true)
  assert.ok(done.found.rows['tasks.user_id'])
  assert.deepEqual(done.left!.rows, {})
})

test('an erase job erases only an account that is deleted', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  await lived(a)
  await eraseJob({ userId: a.u.id })
  await eraseJob({})
  await eraseJob(null)
  assert.ok((await rows('messages', a.u.id)) > 0)
  assert.equal((await users.byId(a.u.id))!.status, 'active')
})

test('deleting an account ends the person’s live Chat streams on every copy of the server, and forgets their chats’ counts', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  // Each copy hears it the way web/live.ts listens: one connection, LISTENing on Chat's channel.
  const pg = (await import('pg')).default
  const { CHANNEL } = await import('../src/db/changes.ts')
  const ear = new pg.Client({ connectionString: process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL })
  await ear.connect()
  const heard: string[] = []
  ear.on('notification', (n) => void heard.push(n.payload ?? ''))
  await ear.query(`LISTEN ${CHANNEL}`)
  await q(`INSERT INTO chat_versions (owner, thread, v) VALUES ($1, 'impulse', 3)`, [a.u.id])
  try {
    await deleteAccount(a.u.id)
    assert.equal((await q(`SELECT 1 FROM chat_versions WHERE owner = $1`, [a.u.id])).length, 0, 'what counted their chats goes too')
    const t0 = Date.now()
    while (!heard.includes(`x|u|${a.u.id}|`) && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 10))
    assert.ok(heard.includes(`x|u|${a.u.id}|`), JSON.stringify(heard))
  } finally {
    await ear.end()
  }
})

test('deleting an account erases the trusted people, connect link and passkeys that are the person’s', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  const c = await person({ name: 'Meera Iyer' })
  await accept(b.u, (await requestConnection(a.u, b.u.phone)).connectionId!)
  await requestConnection(a.u, c.u.phone)
  await messageAgent(a.u, b.u, 'Asha is free on Saturday after 6')
  const sent = `shared/${a.u.id}/${b.u.id}/f1`
  const got = `shared/${b.u.id}/${a.u.id}/f2`
  for (const key of [sent, got]) r2.set(key, { data: new Uint8Array([1]), type: 'application/octet-stream', meta: {} })
  await messageAgent(a.u, b.u, 'The booking', { fileKey: sent })
  await messageAgent(b.u, a.u, 'The menu', { fileKey: got })
  await connectLink(a.u.id)
  await events.add(b.u.id, 'note', { about: 'something else' })
  await q(`INSERT INTO passkeys (id, user_id, public_key, counter) VALUES ('pk-a', $1, '\\x00', 0)`, [a.u.id])
  // Everything else kept per person, one row each.
  const session = (await q<{ id: string }>(`SELECT id FROM sessions WHERE user_id = $1`, [a.u.id]))[0]!.id
  const inGroup = await messages.add({ userId: null, groupId: 'g-1', channel: 'app', direction: 'in', providerId: null, replyTo: null, kind: 'text', body: 'hi all', meta: null, taskId: null })
  await q(`INSERT INTO usage (user_id, day, units) VALUES ($1, '2026-12-05', 1)`, [a.u.id])
  await q(`INSERT INTO calls (id, user_id, medium, direction, peer) VALUES (gen_random_uuid(), $1, 'phone', 'out', '+12025550100')`, [a.u.id])
  await q(`INSERT INTO chat_state (user_id, thread) VALUES ($1, 'impulse')`, [a.u.id])
  await q(`INSERT INTO message_state (user_id, message_id, hidden) VALUES ($1, $2, true)`, [a.u.id, inGroup])
  await q(`INSERT INTO feature_access (user_id, feature) VALUES ($1, 'computer')`, [a.u.id])
  await q(`INSERT INTO cvv_holders (user_id, card_id, replica, until) VALUES ($1, 'card-1', 'r1', now() + interval '1 minute')`, [a.u.id])
  await q(`INSERT INTO browser_leases (user_id, holder) VALUES ($1, 'r1')`, [a.u.id])
  await q(`INSERT INTO passkey_challenges (key, challenge, user_id, expires_at) VALUES ('ch-a', 'x', $1, now() + interval '5 minutes')`, [a.u.id])
  await q(`INSERT INTO group_members (group_id, external_id, user_id) VALUES ('g-1', $1, $1)`, [a.u.id])
  await q(`INSERT INTO invites (code, owner_id) VALUES ('inv-a', $1)`, [a.u.id])
  await q(`INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth) VALUES (gen_random_uuid(), $1, $2, 'https://push.example/a', 'k', 'a')`, [a.u.id, session])
  await deleteAccount(a.u.id)
  // Every table with a column naming a person, other than the tombstone itself.
  const columns = await q<{ table_name: string; column_name: string }>(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('user_id', 'from_user_id', 'to_user_id', 'owner_id')`)
  const left: string[] = []
  for (const c of columns) if ((await rows(c.table_name, a.u.id, c.column_name)) > 0) left.push(`${c.table_name}.${c.column_name}`)
  assert.deepEqual(left.sort(), [])
  assert.ok(!r2.has(sent) && !r2.has(got), 'files sent either way are gone')
  // What b’s and c’s assistants were told stays theirs, naming a only as a deleted account.
  const told = await q<{ kind: string; payload: Record<string, unknown>; consumed_at: Date | null }>(`SELECT kind, payload, consumed_at FROM events WHERE user_id = ANY($1) ORDER BY created_at`, [[b.u.id, c.u.id]])
  assert.deepEqual(told.filter((e) => e.kind === 'agent_message').map((e) => [e.payload.fromName, e.payload.body, e.consumed_at !== null]), [['Deleted account', 'Asha is free on Saturday after 6', true], ['Deleted account', 'The booking', true]], 'and a message b’s assistant had not read yet is marked handled, so it never acts on it')
  assert.ok(told.every((e) => !JSON.stringify(e.payload).includes(a.u.id) && !JSON.stringify(e.payload).includes(a.u.phone) && !/"(from|by)Name":"Asha/.test(JSON.stringify(e.payload))), 'nothing there points at a')
  assert.deepEqual(told.filter((e) => e.kind === 'note').map((e) => e.consumed_at), [null], 'what b has waiting from anyone else still waits')
  const asked = told.filter((e) => e.kind === 'connection_request')
  assert.deepEqual(asked.map((e) => [e.payload.fromName, e.consumed_at !== null]), [['Deleted account', true], ['Deleted account', true]], 'a request c never answered is not put to them')
  assert.equal((await users.byId(b.u.id))!.status, 'active')
})

test('accounts deleted before deletion erased everything are cleaned up the same way, only when asked, and once', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  const c = await person({ name: 'Meera Iyer' })
  await lived(c)
  await accept(b.u, (await requestConnection(a.u, b.u.phone)).connectionId!)
  await messageAgent(a.u, b.u, 'Asha is free on Saturday after 6')
  await connectLink(a.u.id)
  await q(`INSERT INTO passkeys (id, user_id, public_key, counter) VALUES ('pk-old', $1, '\\x00', 0)`, [a.u.id])
  for (const key of [`files/${a.u.id}/kept.pdf`, `shots/${a.u.id}/s.png`]) r2.set(key, { data: new Uint8Array([1]), type: 'application/octet-stream', meta: {} })
  // Deleted as it was before: only the tables erased then, and the tombstone.
  for (const table of ['messages', 'questions', 'events', 'jobs', 'secure_links', 'sandboxes', 'spend', 'identities', 'sessions', 'vault_items', 'tasks', 'open_loops', 'schedules', 'pages', 'memory_notes', 'connectors']) await q(`DELETE FROM ${table} WHERE user_id = $1`, [a.u.id])
  await q(`UPDATE users SET status = 'deleted', phone = 'deleted:' || id, name = NULL, email = NULL, birth_date = NULL, gender = NULL, agent_email = NULL WHERE id = $1`, [a.u.id])
  const tomb = await users.byId(a.u.id)
  const expected = {
    rows: { 'agent_messages.from_user_id': 2, 'agent_messages.to_user_id': 1, 'connect_links.user_id': 1, 'connections.from_user_id': 1, 'connections.to_user_id': 1, 'passkeys.user_id': 1, 'events naming them': 1 },
    files: { files: 1, shots: 1 },
  }
  const dry = await cleanupDeleted(false)
  assert.deepEqual([dry.found.accounts, dry.found.rows, dry.found.files, dry.left], [1, expected.rows, expected.files, undefined], 'a dry run says what is left, by table and folder')
  assert.deepEqual([await rows('passkeys', a.u.id), r2.has(`files/${a.u.id}/kept.pdf`)], [1, true], 'and changes nothing')
  const done = await cleanupDeleted(true)
  assert.deepEqual([done.found.rows, done.left!.rows, done.left!.files], [expected.rows, {}, {}])
  assert.ok(!r2.has(`files/${a.u.id}/kept.pdf`) && !r2.has(`shots/${a.u.id}/s.png`))
  const [told] = await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'agent_message'`, [b.u.id])
  assert.deepEqual([told!.payload.fromName, told!.payload.fromUserId], ['Deleted account', undefined], 'what b was told stays, naming a as gone')
  assert.deepEqual(await users.byId(a.u.id), tomb, 'the tombstone itself is left as it was')
  for (const table of ['messages', 'memory_notes', 'vault_items', 'connectors', 'pages']) assert.ok((await rows(table, c.u.id)) > 0, `${table}: someone else’s stay`)
  assert.ok(r2.has(`files/${c.u.id}/kept`), 'and their files')
  const again = await cleanupDeleted(true)
  assert.deepEqual([again.found.rows, again.found.files], [{}, {}], 'a second run finds nothing')
})

test('deleting imported data removes what was read from connected accounts and the accounts themselves, and keeps what the person said', opts, async () => {
  const a = await person()
  const b = await person()
  for (const who of [a, b]) {
    await memory.add(who.u.id, 'observation', 'Netflix renews on the 3rd', 'google')
    await memory.add(who.u.id, 'observation', 'Uber to the airport at 05:10', 'history')
    await memory.add(who.u.id, 'fact', 'Vegetarian')
    await saveTokens(who.u.id, 'google', { access_token: 't' }, 'x@gmail.com')
    await saveTokens(who.u.id, 'slack', { access_token: 's' })
    // Copies of their mail and calendar, and the push watches that keep them current.
    const [{ id: connector }] = await q<{ id: string }>(`SELECT id FROM connectors WHERE user_id = $1 AND provider = 'google'`, [who.u.id])
    await q(`INSERT INTO google_mail (connector_id, user_id, account, message_id, thread_id, at, sender, subject) VALUES ($1, $2, 'x@gmail.com', 'm1', 't1', now(), 'a@b.com', 'Hello')`, [connector, who.u.id])
    await q(`INSERT INTO google_events (connector_id, user_id, account, event_id, starts, ends, title, status, updated) VALUES ($1, $2, 'x@gmail.com', 'e1', now(), now() + interval '1 hour', 'Dentist', 'confirmed', now())`, [connector, who.u.id])
    await q(`INSERT INTO google_watches (connector_id, kind, channel_id, token) VALUES ($1, 'calendar', $2, 'secret')`, [connector, `ch-${who.u.id}`])
  }
  const watched = async (who: typeof a) => (await q(`SELECT 1 FROM google_watches WHERE channel_id = $1`, [`ch-${who.u.id}`])).length
  assert.equal((await api('/api/me/delete-imported', { body: {} })).status, 401)
  assert.equal((await api('/api/me/delete-imported', { cookie: a.cookie, body: {} })).status, 200)
  assert.deepEqual((await memory.all(a.u.id)).map((m) => m.kind), ['fact'])
  assert.equal(await rows('connectors', a.u.id), 0)
  assert.deepEqual([await rows('google_mail', a.u.id), await rows('google_events', a.u.id), await watched(a)], [0, 0, 0], 'the copies of their mail and calendar go, and the watches')
  assert.deepEqual([await rows('google_mail', b.u.id), await rows('google_events', b.u.id), await watched(b)], [1, 1, 1], 'someone else’s stay')
  assert.equal((await users.byId(a.u.id))!.status, 'active', 'the account stays')
  assert.equal((await memory.all(b.u.id)).length, 3, 'someone else’s is untouched')
  assert.equal(await rows('connectors', b.u.id), 2)
  await deleteImportedData(a.u.id) // again, with nothing left: harmless
})

test('Settings changes the signed-in person’s own account, and checks what it is given', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  const b = await person({ name: 'Vikram Rao' })
  assert.equal((await api('/api/me', { body: { name: 'X' } })).status, 401)
  assert.deepEqual([(await api('/api/me', { cookie: a.cookie, body: { name: '   ' } })).status, (await api('/api/me', { cookie: a.cookie, body: { name: '  ' } })).data.error], [400, 'Name cannot be empty.'])
  // The limit is in the currency of their country, capped at a sum that fits that currency.
  for (const limit of [-1, 1_001, 'lots']) assert.equal((await api('/api/me', { cookie: a.cookie, body: { autopayLimit: limit } })).data.error, 'Enter a limit between 0 and $1,000.', String(limit))
  const ok = await api('/api/me', { cookie: a.cookie, body: { name: '  Asha R ', trainingOptIn: true, connectionsOn: false, timeZone: 'Asia/Kolkata', autopayLimit: 250.9 } })
  assert.equal(ok.status, 200)
  const now = (await users.byId(a.u.id))!
  assert.deepEqual([now.name, now.trainingOptIn, now.connectionsOn, now.timeZone, now.autopayLimit, now.autopayCurrency], ['Asha R', true, false, 'Asia/Kolkata', 250, 'USD'])
  assert.deepEqual((await api('/api/me', { cookie: a.cookie })).data.user.currency, { code: 'USD', symbol: '$', name: 'US dollars', max: 1_000 }, 'Settings is told the currency, its symbol and its cap')
  await q(`UPDATE users SET country = 'IN' WHERE id = $1`, [b.u.id])
  assert.equal((await api('/api/me', { cookie: b.cookie, body: { autopayLimit: 100_001 } })).data.error, 'Enter a limit between 0 and ₹1,00,000.')
  assert.equal((await api('/api/me', { cookie: b.cookie, body: { autopayLimit: 5_000 } })).status, 200)
  assert.deepEqual([(await users.byId(b.u.id))!.autopayLimit, (await users.byId(b.u.id))!.autopayCurrency], [5_000, 'INR'])
  // A country whose currency Impulse does not know yet always asks: no limit can be set there.
  await q(`UPDATE users SET country = 'AQ' WHERE id = $1`, [b.u.id])
  assert.equal((await api('/api/me', { cookie: b.cookie })).data.user.currency.code, 'INR', 'a limit already set is shown in its own currency')
  assert.equal((await api('/api/me', { cookie: b.cookie, body: { autopayLimit: 0 } })).status, 200, 'turning it off always works')
  assert.equal((await api('/api/me', { cookie: b.cookie })).data.user.currency, null)
  assert.equal((await api('/api/me', { cookie: b.cookie, body: { autopayLimit: 10 } })).data.error, 'Spending without asking is not offered in your currency yet.')
  // A field it does not know about, or another person's id, changes nothing else.
  await api('/api/me', { cookie: a.cookie, body: { id: b.u.id, userId: b.u.id, phone: '+10000000000', status: 'deleted', name: 'Asha' } })
  assert.equal((await users.byId(a.u.id))!.phone, a.u.phone)
  assert.equal((await users.byId(a.u.id))!.status, 'active')
  const other = (await users.byId(b.u.id))!
  assert.deepEqual([other.name, other.timeZone, other.connectionsOn], ['Vikram Rao', 'America/New_York', true])
  await updateAccount(a.u.id, { timeZone: '' })
  assert.equal((await users.byId(a.u.id))!.timeZone, 'Asia/Kolkata', 'an empty time zone is ignored')
  await updateAccount(a.u.id, {}) // nothing to change: nothing written
  assert.equal((await api('/api/me', { cookie: a.cookie, body: { autopayLimit: 0 } })).status, 200, 'zero turns paying off')
})

test('an iCloud address links to the signed-in account', opts, async () => {
  const a = await person()
  assert.equal((await api('/api/me/icloud', { body: { email: 'a@icloud.com' } })).status, 401)
  assert.deepEqual([(await api('/api/me/icloud', { cookie: a.cookie, body: { email: 'nope' } })).status, (await api('/api/me/icloud', { cookie: a.cookie, body: {} })).data.error], [400, 'Enter the email you use for iMessage.'])
  assert.equal((await api('/api/me/icloud', { cookie: a.cookie, body: { email: ' Asha@iCloud.com ' } })).status, 200)
  assert.equal((await identities.find('imessage', 'asha@icloud.com'))!.userId, a.u.id)
  const me = await api('/api/me', { cookie: a.cookie })
  assert.ok(me.data.channels.some((c: { channel: string; address: string }) => c.channel === 'imessage' && c.address === 'asha@icloud.com'))
})

test('an iCloud address linked to one account cannot be taken by another', opts, async () => {
  const a = await person()
  const b = await person()
  await api('/api/me/icloud', { cookie: a.cookie, body: { email: 'asha@icloud.com' } })
  const taken = await api('/api/me/icloud', { cookie: b.cookie, body: { email: 'asha@icloud.com' } })
  assert.deepEqual([taken.status, taken.data.error], [409, 'That address is already linked to another Impulse account.'])
  assert.equal((await identities.find('imessage', 'asha@icloud.com'))!.userId, a.u.id)
  assert.equal((await api('/api/me/icloud', { cookie: a.cookie, body: { email: 'asha@icloud.com' } })).status, 200, 'its owner can save it again')
})

test('“Connect WhatsApp” gives a link with a plain greeting, or a one-time code for another number', opts, async () => {
  const a = await person()
  assert.equal((await api('/api/me/connect-channel', { body: { channel: 'whatsapp' } })).status, 401)
  assert.deepEqual([(await api('/api/me/connect-channel', { cookie: a.cookie, body: { channel: 'telegram' } })).status, (await api('/api/me/connect-channel', { cookie: a.cookie, body: { channel: 'sms' } })).data.error], [400, 'Only WhatsApp can be connected this way.'])
  const own = await api('/api/me/connect-channel', { cookie: a.cookie, body: { channel: 'whatsapp' } })
  assert.equal(own.data.link, `https://wa.me/15550100200?text=${encodeURIComponent('Hey Impulse!')}`)
  const other = await api('/api/me/connect-channel', { cookie: a.cookie, body: { channel: 'whatsapp', otherNumber: true } })
  const text = decodeURIComponent(new URL(other.data.link).searchParams.get('text')!)
  const token = /^Hey Impulse! Connect me (\S+)$/.exec(text)![1]!
  const link = (await findLink(token))!
  assert.deepEqual([link.userId, link.purpose, (link.meta as { channel: string }).channel], [a.u.id, 'connect_channel', 'whatsapp'])
  assert.ok(link.expiresAt.getTime() - Date.now() <= 30 * 60_000 + 5000, 'it works for half an hour')
  const real = providers.whatsapp
  providers.whatsapp = async () => undefined
  forgetNumbers()
  try {
    assert.deepEqual([(await api('/api/me/connect-channel', { cookie: a.cookie, body: { channel: 'whatsapp' } })).status], [503])
  } finally {
    providers.whatsapp = real
    forgetNumbers()
  }
})

test('the accounts a person can connect, and which they have, are their own', opts, async () => {
  const a = await person()
  const b = await person()
  await saveTokens(b.u.id, 'google', { access_token: 't', scope: 'https://www.googleapis.com/auth/calendar.events' }, 'b@gmail.com')
  await saveTokens(a.u.id, 'github', { access_token: 'g' }, 'asha-gh')
  assert.equal((await api('/api/connectors')).status, 401)
  const list = (await api('/api/connectors', { cookie: a.cookie })).data.connectors as Array<{ id: string; connected: boolean; accounts: string[]; access: Record<string, string[]>; available: boolean }>
  const google = list.find((c) => c.id === 'google')!
  assert.deepEqual([google.connected, google.accounts, google.access], [false, [], {}], 'someone else’s Google is not shown')
  const github = list.find((c) => c.id === 'github')!
  assert.deepEqual([github.connected, github.accounts, github.access], [true, ['asha-gh'], { 'asha-gh': [] }])
  assert.equal(google.available, !!config.google.clientId)
  assert.deepEqual(list.map((c) => c.id), ['google', 'outlook', 'linear', 'notion', 'github', 'slack', 'granola', 'shopify', 'stripe_link', '1password', 'plaid'])
})

test('a person’s usage today is theirs', opts, async () => {
  const a = await person()
  await q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd, created_at) VALUES (gen_random_uuid(), $1, 'm', 'main:reply', 1, 1, 0, 0, 0.5, now())`, [a.u.id])
  const b = await person()
  assert.equal((await api('/api/usage')).status, 401)
  assert.equal((await api('/api/usage', { cookie: a.cookie })).data.used, 0.5)
  assert.equal((await api('/api/usage', { cookie: b.cookie })).data.used, 0)
})

test('the dashboard answers only the people listed as admins, and as if it were not there for anyone else', opts, async () => {
  const admin = await person({ phone: '+12025550990' })
  const other = await person()
  process.env.IMPULSE_ADMIN_PHONES = '+1 202 555 0990'
  for (const path of ['/api/admin/metrics', '/api/admin/people', `/api/admin/people/${other.u.id}`]) {
    assert.equal((await api(path)).status, 401, path)
    const no = await api(path, { cookie: other.cookie })
    assert.deepEqual([no.status, no.data.error], [404, 'Not found.'], path)
  }
  const m = await api('/api/admin/metrics?days=3', { cookie: admin.cookie })
  assert.equal(m.status, 200)
  assert.equal(m.data.daily.length, 7, 'at least a week')
  assert.equal((await api('/api/admin/metrics?days=900', { cookie: admin.cookie })).data.daily.length, 180, 'at most half a year')
  assert.equal((await api('/api/admin/metrics?days=x', { cookie: admin.cookie })).data.daily.length, 30)
  const list = await api(`/api/admin/people?q=${encodeURIComponent(other.u.name!)}`, { cookie: admin.cookie })
  assert.deepEqual(list.data.people.map((p: { id: string }) => p.id), [other.u.id])
  assert.ok(!JSON.stringify(list.data).includes(other.u.phone), 'no full phone numbers')
  const one = await api(`/api/admin/people/${other.u.id}?days=14`, { cookie: admin.cookie })
  assert.deepEqual([one.status, one.data.daily.length], [200, 14])
  assert.equal((await api('/api/admin/people/nobody', { cookie: admin.cookie })).status, 404)
  assert.equal((await meData(admin.u)).admin, true)
  assert.equal((await meData(other.u)).admin, undefined)
})

test('the owner sees what Impulse learned and can retire or restore a lesson, and nobody else can', opts, async () => {
  const admin = await person({ phone: '+12025550991' })
  const other = await person()
  process.env.IMPULSE_ADMIN_PHONES = '+1 202 555 0991'
  const [l] = await q<{ id: string }>(`INSERT INTO lessons (id, site, text, status, support, activated_at, seen_tasks, seen_failed) VALUES ('lesson-1', 'blinkit.com', 'Check the delivery slot first.', 'active', 4, now(), 12, 2) RETURNING id`)
  await q(`INSERT INTO learning_cases (id, person, kind, summary, outcome) VALUES ('case-1', 'p', 'task_failed', 'Went wrong: a private detail of a case', 'failed')`)
  for (const [path, o] of [['/api/admin/lessons', {}], [`/api/admin/lessons/${l!.id}`, { body: { status: 'retired' } }]] as const) {
    assert.equal((await api(path, o)).status, 401, path)
    assert.equal((await api(path, { ...o, cookie: other.cookie })).status, 404, path)
  }
  const list = await api('/api/admin/lessons', { cookie: admin.cookie })
  assert.deepEqual(list.data.lessons.map((x: Record<string, unknown>) => [x.site, x.text, x.status, x.support, x.seenTasks, x.seenFailed]), [['blinkit.com', 'Check the delivery slot first.', 'active', 4, 12, 2]])
  assert.ok(!JSON.stringify(list.data).includes('private detail'), 'never a case')
  assert.equal((await api(`/api/admin/lessons/${l!.id}`, { cookie: admin.cookie, body: { status: 'retired' } })).status, 200)
  assert.deepEqual(await q(`SELECT status, retired_by FROM lessons`), [{ status: 'retired', retired_by: 'owner' }])
  assert.equal((await api(`/api/admin/lessons/${l!.id}`, { cookie: admin.cookie, body: { status: 'active' } })).status, 200)
  assert.deepEqual(await q(`SELECT status, retired_by FROM lessons`), [{ status: 'active', retired_by: null }])
  assert.equal((await api(`/api/admin/lessons/${l!.id}`, { cookie: admin.cookie, body: { status: 'deleted' } })).status, 400)
  assert.equal((await api('/api/admin/lessons/nope', { cookie: admin.cookie, body: { status: 'retired' } })).status, 404)
  await q(`UPDATE lessons SET status = 'rejected', retired_by = 'safety'`)
  assert.equal((await api(`/api/admin/lessons/${l!.id}`, { cookie: admin.cookie, body: { status: 'active' } })).status, 404, 'a lesson the safety check rejected is never restored')
  assert.deepEqual(await q(`SELECT status FROM lessons`), [{ status: 'rejected' }])
})

test('what /api/me says is the signed-in person’s, without the app’s own chat address', opts, async () => {
  const a = await person({ name: 'Asha Rao' })
  await identities.upsert(a.u.id, 'whatsapp', a.u.phone)
  await identities.upsert(a.u.id, 'app', a.u.id)
  const me = await api('/api/me', { cookie: a.cookie })
  assert.equal(me.data.user.id, a.u.id)
  assert.deepEqual(me.data.channels, [{ channel: 'whatsapp', address: a.u.phone }])
  assert.equal(me.data.user.chatted, false)
  assert.equal(me.data.numbers.whatsapp, '+15550100200')
  assert.equal((await api('/api/me')).status, 401)
})

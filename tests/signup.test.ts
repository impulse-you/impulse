// Who gets in. Sign-up is open: anyone can use Impulse without an invite.
// The waitlist is kept for two cases only: Impulse is at capacity, or
// IMPULSE_OPEN_SIGNUP=0 switches it back on.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { events, users } from '../src/db/repo.ts'
import { sendCode, verifyCode } from '../src/web/auth.ts'
import { drainWaitlist, letsInNow, newAccountsOpen, room, roomToday, signupOpen } from '../src/web/admit.ts'
import { SIGNUP_CLOSED } from '../shared/signin.ts'
import { inviteFor } from '../src/web/api.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const saved = { open: process.env.IMPULSE_OPEN_SIGNUP, cap: process.env.IMPULSE_CAPACITY, accounts: process.env.IMPULSE_NEW_ACCOUNTS }
const set = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v))

beforeEach(async () => {
  if (hasDb) await wipe()
  set('IMPULSE_OPEN_SIGNUP', undefined)
  set('IMPULSE_CAPACITY', undefined)
  process.env.IMPULSE_LIMITS = '0'
})
afterEach(() => {
  set('IMPULSE_OPEN_SIGNUP', saved.open)
  set('IMPULSE_CAPACITY', saved.cap)
  set('IMPULSE_NEW_ACCOUNTS', saved.accounts)
})
after(async () => {
  if (hasDb) await closeDb()
})

/** Signs a number in the way the sign-in page does: ask for a code, then enter it. */
async function signIn(phone: string, invite?: string) {
  let code = ''
  await q(`DELETE FROM sign_in_codes WHERE phone = $1`, [phone])
  await sendCode(phone, async (_p, c) => ((code = c), 'sms' as const))
  return verifyCode(phone, code, { country: 'US', timeZone: 'America/New_York', ...(invite ? { invite } : {}) })
}
const inviteCode = async (ownerId: string) => (await inviteFor(ownerId)).link.split('/').pop()!

test('new accounts are closed unless IMPULSE_NEW_ACCOUNTS=1 opens them (the owner closed sign-up, 16 Dec 2026)', opts, async () => {
  const known = (await signIn('+12025550140')).user
  process.env.IMPULSE_OPEN_SIGNUP = '0'
  const waiting = (await signIn('+12025550141')).user
  set('IMPULSE_OPEN_SIGNUP', undefined)
  const owner = await inviteCode(known.id)
  set('IMPULSE_NEW_ACCOUNTS', undefined)
  assert.equal(newAccountsOpen(), false, 'closed by default')
  // A new number is told at once, before any code is sent, so no text is paid for.
  let sent = 0
  await assert.rejects(sendCode('+12025550142', async () => (sent++, 'sms' as const)), (e: Error & { status?: number }) => e.message === SIGNUP_CLOSED && e.status === 403)
  assert.equal(sent, 0, 'no code went to a new number')
  // A code that went out before sign-up closed makes no account either, invite or not.
  process.env.IMPULSE_NEW_ACCOUNTS = '1'
  let code = ''
  await sendCode('+12025550143', async (_p, c) => ((code = c), 'sms' as const))
  set('IMPULSE_NEW_ACCOUNTS', undefined)
  await assert.rejects(verifyCode('+12025550143', code, { invite: owner }), (e: Error) => e.message === SIGNUP_CLOSED)
  assert.equal(await users.byPhone('+12025550143'), undefined, 'no account was made')
  // People who already have an account sign in as before, whether using Impulse or waiting.
  assert.equal((await signIn('+12025550140')).user.id, known.id)
  assert.equal((await signIn('+12025550141')).user.id, waiting.id)
  process.env.IMPULSE_NEW_ACCOUNTS = '1'
  assert.equal(newAccountsOpen(), true)
  assert.equal((await signIn('+12025550144')).isNew, true, 'reopened, a new number signs up again')
})

test('anyone who signs up can use Impulse at once, with no invite', opts, async () => {
  assert.equal(signupOpen(), true, 'open unless switched off')
  const r = await signIn('+12025550161')
  assert.equal(r.isNew, true)
  assert.equal(r.user.status, 'active')
  assert.equal(r.user.invitedBy, null)
})

test('an invite is optional: it records who shared Impulse, and is not needed to get in', opts, async () => {
  const owner = (await signIn('+12025550162')).user
  const code = await inviteCode(owner.id)
  const friend = (await signIn('+12025550163', code)).user
  assert.equal(friend.status, 'active')
  assert.equal(friend.invitedBy, owner.id)
  assert.equal((await inviteFor(owner.id)).used, 1)
  const stranger = (await signIn('+12025550164', 'not-a-real-code')).user
  assert.equal(stranger.status, 'active', 'a bad invite code does not keep anyone out')
  assert.equal(stranger.invitedBy, null)
})

test("a person's own invite link takes any number of people; a campaign link stops at its cap", opts, async () => {
  const owner = (await signIn('+12025550150')).user
  const code = await inviteCode(owner.id)
  for (let i = 0; i < 12; i++) assert.equal((await signIn(`+120255502${String(i).padStart(2, '0')}`, code)).user.invitedBy, owner.id, `friend ${i + 1}`)
  assert.equal((await inviteFor(owner.id)).used, 12)
  const { useInvite } = await import('../src/web/auth.ts')
  assert.ok(await useInvite(code), 'still open after twelve')
  await q(`INSERT INTO invites (code, kind, capacity, used) VALUES ('campaign1', 'campaign', 2, 2)`)
  assert.equal(await useInvite('campaign1'), undefined, 'a campaign link at its cap takes nobody more')
})

test('with the waitlist switched on, only an invite gets someone in', opts, async () => {
  const owner = (await signIn('+12025550165')).user
  process.env.IMPULSE_OPEN_SIGNUP = '0'
  assert.equal(await letsInNow(), false)
  assert.equal((await signIn('+12025550166')).user.status, 'waitlist')
  assert.equal((await signIn('+12025550167', await inviteCode(owner.id))).user.status, 'active')
})

test('at capacity new people wait, an invite still gets in, and nobody is let in past the limit', opts, async () => {
  const owner = (await signIn('+12025550168')).user
  process.env.IMPULSE_CAPACITY = '1'
  assert.equal(await room(), 0)
  const waiting = (await signIn('+12025550169')).user
  assert.equal(waiting.status, 'waitlist')
  assert.equal(await drainWaitlist(), 0, 'no room, so nobody is let in')
  assert.equal((await signIn('+12025550170', await inviteCode(owner.id))).user.status, 'active')
  process.env.IMPULSE_CAPACITY = '10'
  assert.equal(await drainWaitlist(), 1)
  assert.equal((await users.byId(waiting.id))!.status, 'active')
})

test('someone who was waiting is let in when they sign in again, and is told once', opts, async () => {
  process.env.IMPULSE_OPEN_SIGNUP = '0'
  const u = (await signIn('+12025550171')).user
  assert.equal(u.status, 'waitlist')
  set('IMPULSE_OPEN_SIGNUP', undefined)
  const again = await signIn('+12025550171')
  assert.equal(again.isNew, false)
  assert.equal(again.user.status, 'active')
  assert.deepEqual((await events.take(u.id)).map((e) => e.kind), ['admitted'], 'the agent is woken to tell them')
  await signIn('+12025550171')
  assert.deepEqual((await events.take(u.id)).map((e) => e.kind), [], 'not told a second time')
})

test('the waitlist drains oldest first, only as far as there is room, and not at all when switched on', opts, async () => {
  process.env.IMPULSE_OPEN_SIGNUP = '0'
  const ids: string[] = []
  for (const [i, p] of ['+12025550172', '+12025550173', '+12025550174'].entries()) {
    const u = (await signIn(p)).user
    await q(`UPDATE users SET created_at = now() - ($2::int * interval '1 hour') WHERE id = $1`, [u.id, 10 - i])
    ids.push(u.id)
  }
  assert.equal(await drainWaitlist(), 0, 'the waitlist is on')
  set('IMPULSE_OPEN_SIGNUP', undefined)
  process.env.IMPULSE_CAPACITY = '2'
  assert.equal(await drainWaitlist(), 2)
  const status = async () => Promise.all(ids.map(async (id) => (await users.byId(id))!.status))
  assert.deepEqual(await status(), ['active', 'active', 'waitlist'], 'the two who waited longest')
  process.env.IMPULSE_CAPACITY = '100'
  assert.equal(await drainWaitlist(), 1)
  assert.deepEqual(await status(), ['active', 'active', 'active'])
})

test('the invite popup and the invite page say whether an invite is needed', opts, async () => {
  const owner = (await signIn('+12025550175')).user
  assert.equal((await inviteFor(owner.id)).open, true)
  process.env.IMPULSE_OPEN_SIGNUP = '0'
  assert.equal((await inviteFor(owner.id)).open, false)
})

test('only so many people are let in per day: the rest wait in the queue until tomorrow, and nobody is turned away', opts, async () => {
  delete process.env.IMPULSE_LIMITS
  process.env.IMPULSE_ADMIT_PER_DAY = '2'
  try {
    assert.equal(await roomToday(), 2)
    assert.equal(await letsInNow(), true)
    assert.equal(await roomToday(), 2, 'asking whether there is room lets nobody in')
    assert.equal((await signIn('+12025550171')).user.status, 'active')
    assert.equal((await signIn('+12025550172')).user.status, 'active')
    assert.equal(await roomToday(), 0)
    const third = (await signIn('+12025550173')).user
    assert.equal(third.status, 'waitlist', 'the third person today waits')
    assert.equal(await drainWaitlist(), 0, 'and the queue does not let them in behind the ceiling\'s back')
    assert.equal((await signIn('+12025550173')).user.status, 'waitlist', 'signing in again today changes nothing')
    // Tomorrow the count starts again, and the queue lets them in.
    await q(`UPDATE limits SET reset_at = now() - interval '1 minute' WHERE key = 'admit:day'`)
    assert.equal(await roomToday(), 2)
    assert.equal(await drainWaitlist(), 1)
    assert.equal((await users.byId(third.id))!.status, 'active')
    assert.equal(await roomToday(), 1, 'people let in from the queue count too')
  } finally {
    delete process.env.IMPULSE_ADMIT_PER_DAY
    process.env.IMPULSE_LIMITS = '0'
  }
})

test('the human check is given a real address or none: never the network form used for limits', async () => {
  const { verifyTurnstile } = await import('../src/web/auth.ts')
  const { config } = await import('../src/config.ts')
  const realFetch = globalThis.fetch
  const savedSecret = config.turnstile.secret
  const seen: Array<string | null> = []
  config.turnstile.secret = 'test-secret'
  globalThis.fetch = (async (_url: unknown, init?: { body?: URLSearchParams }) => {
    seen.push(init?.body?.get('remoteip') ?? null)
    return new Response(JSON.stringify({ success: true }), { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    assert.equal(await verifyTurnstile('tok', '203.0.113.7'), true)
    assert.equal(await verifyTurnstile('tok', '2405:201:2020:b8d1::/64'), true, 'an IPv6 visitor is still checked')
    assert.equal(await verifyTurnstile('tok', '2405:201:2020:b8d1::1'), true)
    assert.equal(await verifyTurnstile('tok', undefined), true)
    assert.deepEqual(seen, ['203.0.113.7', null, '2405:201:2020:b8d1::1', null])
    assert.equal(await verifyTurnstile(undefined, '203.0.113.7'), false, 'no token, no pass')
  } finally {
    globalThis.fetch = realFetch
    config.turnstile.secret = savedSecret
  }
})


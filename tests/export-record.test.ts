// What the data export needs recorded as it happens, because nothing else keeps it: how and from where each
// sign-in came (a session is deleted at sign-out), where the account was made, each change to a privacy
// setting, and each time a task used the person's browser (browser_leases keeps only who holds it now).
import { api, codesSent, fakeDist, hasDb, opts, person, reset, startServer, stopServer, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { config } from '../src/config.ts'
import { newDevice } from '../src/safety/device.ts'
import { signInFrom, startSession } from '../src/web/auth.ts'
import { acquireBrowser, setBrowserFactory } from '../src/agent/task.ts'
import type { BrowserLease } from '../src/computer/e2b.ts'

const EDGE = 'edge-secret-for-tests-0123456789'
const saved = { template: config.whatsapp.signinTemplate, limits: process.env.IMPULSE_LIMITS, edge: process.env.IMPULSE_EDGE_SECRET }
before(async () => {
  fakeDist()
  await startServer()
})
beforeEach(async () => {
  reset()
  config.whatsapp.signinTemplate = 'impulse_signin'
  process.env.IMPULSE_LIMITS = '0'
  process.env.IMPULSE_EDGE_SECRET = EDGE
  if (hasDb) await wipe()
})
afterEach(() => {
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  config.whatsapp.signinTemplate = saved.template
  for (const [k, v] of [['IMPULSE_LIMITS', saved.limits], ['IMPULSE_EDGE_SECRET', saved.edge]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  await stopServer()
  if (hasDb) await closeDb()
})

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1'
/** Through the edge: its secret, the visitor's address and where Cloudflare places them. */
const viaEdge = { 'x-impulse-edge': EDGE, 'cf-connecting-ip': '203.0.113.9', 'cf-ipcountry': 'IN', 'cf-ipcity': 'Pune', 'cf-region': 'Maharashtra', 'user-agent': IPHONE }

async function signIn(phone: string, headers: Record<string, string>) {
  const device = `imp_d=${newDevice(Date.now() - 60_000)!}`
  assert.equal((await api('/api/auth/code', { body: { phone, turnstile: 'ok' }, headers: { ...headers, cookie: device } })).status, 200)
  const code = codesSent.at(-1)!.code
  const r = await api('/api/auth/verify', { body: { phone, code, country: 'IN', timeZone: 'Asia/Kolkata' }, headers })
  assert.equal(r.status, 200)
  const [u] = await q<{ id: string; signup_place: string | null }>(`SELECT id, signup_place FROM users WHERE phone = $1`, [phone])
  return u!
}

test('a sign-in by code keeps how and from where, and the place an account was made, from the edge only', opts, async () => {
  const u = await signIn('+919800000501', viaEdge)
  assert.equal(u.signup_place, 'Pune, Maharashtra, IN', 'the place it was made, as the edge saw it')
  const [s] = await q(`SELECT method, network, agent, country, city FROM sessions WHERE user_id = $1`, [u.id])
  assert.deepEqual(s, { method: 'code', network: '203.0.113.9', agent: IPHONE, country: 'IN', city: 'Pune' })
  // A session is deleted at sign-out, so the sign-in is also kept as an event the export reads.
  const ev = await q<{ payload: Record<string, unknown>; consumed: boolean }>(`SELECT payload, consumed_at IS NOT NULL AS consumed FROM events WHERE user_id = $1 AND kind = 'sign_in'`, [u.id])
  assert.deepEqual(ev, [{ payload: { method: 'code', network: '203.0.113.9', agent: IPHONE, country: 'IN', city: 'Pune' }, consumed: true }], 'noted, never waking a turn')

  // Signing in again does not move where the account was made. Headers that did not come through the edge
  // could say anything, so their place is not kept.
  await q(`UPDATE sign_in_codes SET sent_at = now() - interval '1 minute'`)
  await signIn('+919800000501', { 'x-real-ip': '198.51.100.4', 'cf-ipcountry': 'FR', 'cf-ipcity': 'Paris', 'user-agent': 'x'.repeat(2_000) })
  assert.equal((await q<{ p: string }>(`SELECT signup_place AS p FROM users WHERE id = $1`, [u.id]))[0]!.p, 'Pune, Maharashtra, IN')
  const later = await q<{ network: string; country: string | null; city: string | null; n: number }>(`SELECT network, country, city, length(agent) AS n FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [u.id])
  assert.deepEqual(later, [{ network: '198.51.100.4', country: null, city: null, n: 300 }], 'no place without the edge, and a user agent cut to a sane length')

  // A new account made outside the edge has no place.
  const v = await signIn('+919800000502', { 'x-real-ip': '198.51.100.5' })
  assert.equal(v.signup_place, null)
})

test('the place from the edge is read only when the edge vouches for it, and missing parts are left out', () => {
  assert.deepEqual(signInFrom(viaEdge, '10.0.0.1'), { network: '203.0.113.9', agent: IPHONE, country: 'IN', city: 'Pune', region: 'Maharashtra' })
  assert.deepEqual(signInFrom({ ...viaEdge, 'x-impulse-edge': 'a-wrong-secret-of-the-same-size!' }, '10.0.0.1'), { network: '10.0.0.1', agent: IPHONE })
  assert.deepEqual(signInFrom({ 'x-impulse-edge': EDGE, 'cf-ipcountry': 'DE' }, '10.0.0.1'), { network: '10.0.0.1', country: 'DE' })
})

test('a passkey sign-in is kept the same way, marked as a passkey', opts, async () => {
  const sam = await person()
  const token = await startSession(sam.u, 'passkey', { network: '203.0.113.20', agent: 'Firefox', country: 'GB', city: 'Leeds' })
  const [s] = await q(`SELECT method, network, agent, country, city FROM sessions WHERE user_id = $1 AND agent = 'Firefox'`, [sam.u.id])
  assert.deepEqual(s, { method: 'passkey', network: '203.0.113.20', agent: 'Firefox', country: 'GB', city: 'Leeds' })
  assert.ok(token.length >= 32)
  assert.equal((await q(`SELECT 1 FROM events WHERE user_id = $1 AND kind = 'sign_in' AND payload->>'method' = 'passkey'`, [sam.u.id])).length, 1)
})

test('each privacy setting that changes is kept as a consent, with its new value; one that does not change is not', opts, async () => {
  const sam = await person()
  const set = (body: Record<string, unknown>) => api('/api/me', { cookie: sam.cookie, body })
  assert.equal((await set({ trainingOptIn: false })).status, 200)
  assert.equal((await set({ trainingOptIn: false })).status, 200, 'the same value again')
  assert.equal((await set({ connectionsOn: false, name: 'Sam' })).status, 200)
  assert.equal((await set({ trainingOptIn: true })).status, 200)
  assert.equal((await set({ name: 'Sam Rao' })).status, 200, 'not a privacy setting')
  const kept = await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM events WHERE user_id = $1 AND kind = 'consent' ORDER BY created_at, id`, [sam.u.id])
  assert.deepEqual(kept.map((k) => k.payload).sort((a, b) => String(a.setting).localeCompare(String(b.setting)) || String(a.value).localeCompare(String(b.value))), [
    { setting: 'connectionsOn', value: false },
    { setting: 'trainingOptIn', value: false },
    { setting: 'trainingOptIn', value: true },
  ])
})

test('each time a task takes the browser it is kept with the task title, and closed when it is let go', opts, async () => {
  const sam = await person()
  let released = 0
  const lease = { sandboxId: 'sbx', primary: true, release: async () => void released++ } as unknown as BrowserLease
  setBrowserFactory(async () => lease)
  try {
    const got = await acquireBrowser(sam.u.id, false, { id: 'task-1', title: 'Order wafers' })
    const open = await q<{ task_id: string; title: string; ended: boolean }>(`SELECT task_id, title, ended_at IS NOT NULL AS ended FROM browser_sessions WHERE user_id = $1`, [sam.u.id])
    assert.deepEqual(open, [{ task_id: 'task-1', title: 'Order wafers', ended: false }])
    await got.release()
    await got.release()
    assert.equal(released, 1, 'let go once, however often asked')
    const closed = await q<{ ended: boolean }>(`SELECT ended_at IS NOT NULL AS ended FROM browser_sessions WHERE user_id = $1`, [sam.u.id])
    assert.deepEqual(closed, [{ ended: true }])
    // A browser that could not be had leaves nothing behind.
    setBrowserFactory(async () => { throw new Error('no browser') })
    await assert.rejects(acquireBrowser(sam.u.id, false, { id: 'task-2', title: 'Book a table' }), /no browser/)
    assert.equal((await q(`SELECT 1 FROM browser_sessions WHERE user_id = $1`, [sam.u.id])).length, 1)
  } finally {
    setBrowserFactory(undefined)
  }
})

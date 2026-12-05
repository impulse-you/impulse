// What a person and Impulse as a whole have spent today is read before every model call and every turn. Summing
// the day's spend each time is a read that grows with how much everyone does, so each copy keeps the totals for
// a short while. These tests hold the promise that makes that safe: spending on this copy counts at once, and
// spending on another copy counts within the cache window, so a person (or Impulse) at its cap is stopped.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { spend, users } from '../src/db/repo.ts'
import { runAgent, SpendCapReached } from '../src/agent/claude.ts'
import { usage, usedToday } from '../src/agent/usage.ts'
import { ScriptedModel, uninstall } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
delete process.env.IMPULSE_SPEND_LEDGER
const saved = { ttl: process.env.IMPULSE_SPEND_CACHE_MS, allowance: process.env.IMPULSE_DAILY_ALLOWANCE_USD, admins: process.env.IMPULSE_ADMIN_PHONES }
const WINDOW = 300

beforeEach(async () => {
  if (hasDb) await wipe()
  // A short window, so a test can wait it out; in production it is about a minute.
  process.env.IMPULSE_SPEND_CACHE_MS = String(WINDOW)
  process.env.IMPULSE_DAILY_ALLOWANCE_USD = '5'
  delete process.env.IMPULSE_ADMIN_PHONES
})
afterEach(() => {
  uninstall()
  delete process.env.IMPULSE_SPEND_CAP_DAY_USD
  for (const [k, v] of [['IMPULSE_SPEND_CACHE_MS', saved.ttl], ['IMPULSE_DAILY_ALLOWANCE_USD', saved.allowance], ['IMPULSE_ADMIN_PHONES', saved.admins]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
})
after(async () => {
  if (hasDb) await closeDb()
})

let n = 0
const person = () => users.create(`+1202555${String(++n).padStart(4, '0')}`, { status: 'active', timeZone: 'Asia/Kolkata', agentEmail: `sc${n}@mail.impulse.you` })
/** Spending recorded by another copy of the app: straight into the table, past this copy's cache. */
const elsewhere = (userId: string | null, usd: number) => q(`INSERT INTO spend (id, user_id, model, purpose, input_tokens, output_tokens, usd) VALUES (gen_random_uuid(), $1, 'm', 'x', 0, 0, $2)`, [userId, usd])
const here = (userId: string | null, usd: number) => spend.add({ userId, model: 'm', purpose: 'x', inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, usd })
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('a person\'s day total is read once per window, and spending on this copy counts at once', opts, async () => {
  const u = await person()
  await elsewhere(u.id, 1)
  assert.equal(await usedToday(u), 1)
  await elsewhere(u.id, 2)
  assert.equal(await usedToday(u), 1, 'another copy\'s spending waits for the window')
  await here(u.id, 0.5)
  assert.equal(await usedToday(u), 1.5, 'this copy\'s spending is added at once')
  await pause(WINDOW + 50)
  assert.equal(await usedToday(u), 3.5, 'after the window, everything')
})

test('a person at their allowance is held to it: at once on this copy, within the window from another', opts, async () => {
  const a = await person()
  assert.equal((await usage(a)).over, false)
  await here(a.id, 5)
  assert.equal((await usage(a)).over, true, 'the copy that spent it knows at once')

  const b = await person()
  assert.equal((await usage(b)).over, false)
  await elsewhere(b.id, 5)
  await pause(WINDOW + 50)
  assert.equal((await usage(b)).over, true, 'another copy knows within the window')
})

test('a new day starts from nothing, whatever was kept for the day before', opts, async () => {
  const u = await person()
  await elsewhere(u.id, 2)
  const now = new Date()
  assert.equal(await usedToday(u, now), 2)
  assert.equal(await usedToday(u, new Date(now.getTime() + 86400_000)), 0, 'tomorrow is its own day')
})

test('the day\'s cap across everyone stops model calls: at once on this copy, within the window from another', opts, async () => {
  process.env.IMPULSE_SPEND_CAP_DAY_USD = '10'
  new ScriptedModel([{ text: 'one' }, { text: 'two' }, { text: 'three' }]).install()
  await elsewhere(null, 4)
  assert.equal((await runAgent({ purpose: 'test', system: 's', input: 'go', tools: [] })).text, 'one')
  await elsewhere(null, 7)
  assert.equal((await runAgent({ purpose: 'test', system: 's', input: 'go', tools: [] })).text, 'two', 'not yet seen: within the window')
  await pause(WINDOW + 50)
  await assert.rejects(runAgent({ purpose: 'test', system: 's', input: 'go', tools: [] }), SpendCapReached)
})

test('spending on this copy reaches the day\'s cap at once', opts, async () => {
  process.env.IMPULSE_SPEND_CAP_DAY_USD = '10'
  new ScriptedModel([{ text: 'one' }, { text: 'two' }]).install()
  assert.equal((await runAgent({ purpose: 'test', system: 's', input: 'go', tools: [] })).text, 'one')
  await here(null, 10)
  await assert.rejects(runAgent({ purpose: 'test', system: 's', input: 'go', tools: [] }), SpendCapReached)
})

// A traveller's profile, as Instinct keeps one: seat, meal, airlines, where they like to stay and the numbers a
// booking needs, filled from what the person says, from a year of their travel mail and from the Vault page, and
// given to every booking. The numbers are typed into the page by the server and never reach the model.
import { calls, hasDb, jsonResponse, on, opts as dbOpts, person, reset, stray, wipe } from './helpers/acct-standins.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from 'playwright-core'
import { closeDb } from '../src/db/pool.ts'
import { memory, tasks } from '../src/db/repo.ts'
import { saveTokens } from '../src/connect/oauth.ts'
import { learnFrom } from '../src/memory/learn.ts'
import { vault } from '../src/vault/vault.ts'
import { travelTool, travellerFromMail } from '../src/vault/traveller.ts'
import { taskInput, taskTools } from '../src/agent/task.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import { uninstall } from './helpers/model.ts'
import '../src/routes.ts'

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const browserOpts = { skip: !hasDb ? 'TEST_DATABASE_URL not set' : exe ? false : 'no local Chromium' }
let browser: Browser | undefined
let page: Page

before(async () => {
  process.env.IMPULSE_LEARN = '1'
  if (!exe) return
  browser = await chromium.launch({ executablePath: exe, headless: true })
  page = await browser.newPage()
})
beforeEach(async () => {
  reset()
  process.env.IMPULSE_LIMITS = '0'
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  assert.deepEqual(stray, [], 'nothing reached a real service')
})
after(async () => {
  await browser?.close()
  if (hasDb) await closeDb()
})

let n = 0
const said = (text: string) => ({ id: `e${++n}`, kind: 'message', payload: { channel: 'whatsapp', providerId: `p${n}`, kind: 'text', text }, createdAt: new Date() }) as never
const noTravel = { seat: '', meal: '', airlines: '', hotel_areas: '', loyalty: [], known_traveller_number: '', redress_number: '' }

test('what they say about how they travel goes to their travel profile, and a number never into a note', dbOpts, async () => {
  const { u } = await person()
  const judge = (async () => ({ notes: [{ kind: 'preference', subject: 'flights', text: 'Prefers window seats', replaces: '' }], travel: { ...noTravel, seat: 'window', loyalty: [{ programme: 'Flying Blue', number: '1234567' }, { programme: ' ', number: '9' }] } })) as never
  assert.equal(await learnFrom(u, [said('I always sit by the window, and my Flying Blue number is 1234567')], judge), 2)
  const [me] = await vault.list(u.id)
  assert.deepEqual([me!.section, me!.label, me!.hint], ['travel', 'Me', 'Window seat · Member of Flying Blue'])
  assert.equal(await vault.reveal(u.id, me!.id, 'loyalty:Flying Blue'), '1234567')
  assert.ok(!(await memory.all(u.id)).some((m) => m.text.includes('1234567')), 'the number is in the vault only')
  // Nothing about travel said: the profile is left as it is, and no item is made.
  const quiet = (async () => ({ notes: [], travel: noTravel })) as never
  assert.equal(await learnFrom(u, [said('my wife loves tulips')], quiet), 0)
  assert.equal((await vault.list(u.id)).length, 1)
})

test('the agent saves a preference it was told, for them or for someone they book for, and never a number', dbOpts, async () => {
  const { u } = await person()
  const tool = travelTool(u)
  assert.equal(await tool.run({ seat: 'aisle', meal: 'vegetarian' }), 'Saved to their travel profile: Aisle seat · Vegetarian meal.')
  assert.equal(await tool.run({ seat: 'aisle', for: 'Mum' }), "Saved to Mum's travel profile: Aisle seat.")
  assert.equal(await tool.run({ meal: ' ' }), 'Nothing to save: give a seat, meal, airlines or where they like to stay.')
  assert.ok(!('loyalty' in ((tool.input_schema as { properties: Record<string, unknown> }).properties)), 'no number can be given to it')
})

test('a year of travel mail fills the gaps in their profile, and what they typed themselves wins', dbOpts, async () => {
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages?', (req) => {
    assert.match(decodeURIComponent(new URL(req.url).searchParams.get('q') ?? ''), /newer_than:365d \("frequent flyer"/)
    return jsonResponse({ messages: [{ id: 'm1' }, { id: 'm2' }] })
  })
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages/', (req) => {
    const id = new URL(req.url).pathname.split('/').pop()
    return jsonResponse({ id, threadId: `t${id}`, snippet: id === 'm1' ? 'Boarding pass AF 1234 seat 14A Flying Blue 1234567' : 'Boarding pass KL 1001 seat 22F', payload: { headers: [{ name: 'Subject', value: 'Your boarding pass' }, { name: 'From', value: 'Air France <noreply@airfrance.fr>' }, { name: 'Date', value: 'Tue, 1 Dec 2026 10:00:00 +0000' }] } })
  })
  await vault.saveProfile(u.id, 'travel', 'Me', { seat: 'aisle' })
  const seen: string[] = []
  const judge = (async (o: { input: string; system: string }) => (seen.push(o.input), { seat: 'window', meal: '', airlines: 'Air France, KLM', hotel_areas: '', loyalty: [{ programme: 'Flying Blue', number: '1234567' }, { programme: 'Bonvoy', number: 'member' }] })) as never
  assert.equal(await travellerFromMail(u.id, judge), 3)
  assert.match(seen[0]!, /Boarding pass AF 1234 seat 14A/)
  const [me] = await vault.list(u.id)
  assert.equal(me!.hint, 'Aisle seat · Flies Air France, KLM · Member of Flying Blue', 'the seat they chose stays; a word that is not a number is dropped')
  // No travel mail: nothing is asked of the model.
  reset()
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages?', () => jsonResponse({}))
  assert.equal(await travellerFromMail(u.id, (async () => assert.fail('no model call')) as never), 0)
  assert.ok(calls.length === 1)
})

test('a booking task reads their preferences and fills their numbers, which never reach the model', browserOpts, async () => {
  const { u } = await person()
  const me = await vault.add(u.id, 'travel', 'Me', { seat: 'window', meal: 'vegetarian', loyalty: 'Flying Blue 1234567', known_traveller_number: 'KTN98765', passport_number: 'Z1234567' })
  const task = await tasks.create(u.id, 'Book AF 1234 Paris to Nice', null, 'whatsapp', 'Book the 07:40 AF 1234 on 12 Dec, as they usually fly.')
  await page.setContent(`<html><head><title>Passenger details</title></head><body><form>
    <label>Seat preference <select id="seat"><option>No preference</option><option>Window</option><option>Aisle</option></select></label>
    <label>Meal <select id="meal"><option>Standard</option><option>Vegetarian</option></select></label>
    <label>Flying Blue number <input id="fb"></label>
    <label>Known traveller number <input id="ktn"></label>
    <label>Passport number <input id="pp"></label>
    <p>Seats by the window are on the left and right.</p></form></body></html>`)
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true } as unknown as BrowserSession
  const tools = Object.fromEntries((await taskTools(u, task, session, { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false } as never)).map((t) => [t.name, t]))
  const shown: string[] = [await taskInput(u, task)]
  // What a task worker would do: read their profile from its input, choose from it, fill the numbers.
  assert.match(shown[0]!, new RegExp(`- ${me.id}: \\[travel\\] Me \\(Window seat · Vegetarian meal · Member of Flying Blue\\); fields: known_traveller_number, passport_number, loyalty:Flying Blue`))
  shown.push(String(await tools.browser_select!.run({ target: '#seat', option: 'Window' })))
  shown.push(String(await tools.browser_select!.run({ target: '#meal', option: 'Vegetarian' })))
  shown.push(String(await tools.fill_from_vault!.run({ target: '#fb', item_id: me.id, field: 'loyalty:Flying Blue' })))
  shown.push(String(await tools.fill_from_vault!.run({ target: '#ktn', item_id: me.id, field: 'known_traveller_number' })))
  shown.push(String(await tools.fill_from_vault!.run({ target: '#pp', item_id: me.id, field: 'passport_number' })))
  shown.push(String(await tools.browser_read!.run({})))
  shown.push(String(await tools.browser_find!.run({ text: 'number' })))
  assert.deepEqual(await page.evaluate(() => ['#seat', '#meal', '#fb', '#ktn', '#pp'].map((s) => (document.querySelector(s) as HTMLInputElement).value)), ['Window', 'Vegetarian', '1234567', 'KTN98765', 'Z1234567'], 'the page has every value')
  const all = shown.join('\n')
  for (const secret of ['1234567', 'KTN98765', 'Z1234567']) assert.ok(!all.includes(secret), `${secret} never reaches the model`)
  assert.match(all, /window/i, 'while the word "window" on the page is still read')
})

test('the read of the past year after connecting Google fills the profile too, and a failure there redoes nothing', dbOpts, async () => {
  const { ScriptedModel } = await import('./helpers/model.ts')
  const { READ_STEPS, runStep, versionsOf } = await import('../src/connect/read.ts')
  const { q } = await import('../src/db/pool.ts')
  const { u } = await person()
  await saveTokens(u.id, 'google', { access_token: 'tok' }, 'me@gmail.com')
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages?', () => jsonResponse({ messages: [{ id: 'm1' }] }))
  on('https://gmail.googleapis.com/gmail/v1/users/me/messages/', () => jsonResponse({ id: 'm1', threadId: 't1', snippet: 'Boarding pass KL 1001 seat 22F', payload: { headers: [{ name: 'Subject', value: 'Your boarding pass' }] } }))
  // The year's facts, then the travel profile from the same mail.
  let model = new ScriptedModel([], [{ observations: [{ text: 'Flew KL 1001 on 1 Dec' }], orders: [] }, { seat: 'window', meal: '', airlines: 'KLM', hotel_areas: '', loyalty: [] }]).install()
  assert.equal((await runStep(u.id, 'me@gmail.com', 'mail')).status, 'ran')
  model.done()
  assert.equal((await vault.list(u.id))[0]!.hint, 'Window seat · Flies KLM')
  // When the profile cannot be read (the model is busy), the step still counts as read: the year is not read again.
  await q(`DELETE FROM google_reads`)
  model = new ScriptedModel([], [{ observations: [], orders: [] }]).install()
  assert.equal((await runStep(u.id, 'me@gmail.com', 'mail')).status, 'ran')
  model.done()
  const [c] = await q<{ id: string }>(`SELECT id FROM connectors WHERE user_id = $1`, [u.id])
  assert.equal((await versionsOf(c!.id)).get('mail'), READ_STEPS.mail)
  assert.equal((await runStep(u.id, 'me@gmail.com', 'mail')).status, 'current')
})

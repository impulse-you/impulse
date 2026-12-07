// "Buy it when it's back": a yes given ahead of time. The person sees exactly what they say yes to, the task that
// later finds it uses that yes once, and only for the same purchase at no more than they allowed. Runs the task's
// purchase tools against a real page in Chromium and the real database.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from 'playwright-core'
import { taskTools } from '../src/agent/task.ts'
import { mainTools } from '../src/agent/tools.ts'
import { buildContext } from '../src/agent/context.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import { applyAnswer } from '../src/agent/answers.ts'
import { events, identities, questions, tasks, users, type Task, type User } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import '../src/routes.ts'

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))
const opts = { skip: !hasDb ? 'TEST_DATABASE_URL not set' : exe ? false : 'no local Chromium' }
const wa = new FakeChannel('whatsapp')
const PHONE = '+12025550311'
const PHONE2 = '+12025550312'
let browser: Browser
let page: Page

const shop = (total: string) => `<html><head><title>Checkout</title></head><body>
  <p>Pegasus 41, UK 9. Total ${total}</p>
  <button id="pay" onclick="window.n=(window.n||0)+1; document.title='ORDERED '+window.n">Place order</button>
</body></html>`

before(async () => {
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  if (!exe) return
  browser = await chromium.launch({ executablePath: exe, headless: true })
  page = await browser.newPage()
})
beforeEach(async () => {
  if (!hasDb || !exe) return
  await wipe()
  wa.sent.length = 0
  process.env.IMPULSE_LIMITS = '0'
  await page.goto('about:blank')
  await page.setContent(shop('₹11,499'))
})
after(async () => {
  await browser?.close()
  setChannels(undefined)
  if (hasDb) await closeDb()
})

async function person(): Promise<User> {
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'ahead1@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await q(`UPDATE users SET last_user_msg_at = now(), name = 'Sam Rao' WHERE id = $1`, [u.id])
  return (await users.byId(u.id))!
}
async function person2(): Promise<User> {
  const u = await users.create(PHONE2, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'ahead2@mail.impulse.you' })
  await identities.upsert(u.id, 'whatsapp', PHONE2)
  await q(`UPDATE users SET last_user_msg_at = now(), name = 'Ria Shah' WHERE id = $1`, [u.id])
  return (await users.byId(u.id))!
}
/**
 * Starts the task as the assistant does, with start_task: from a turn the person's message woke, or, with `fired`,
 * from one those schedules woke when they went off.
 */
async function taskFor(user: User, instructions: string, fired?: string[]) {
  const start = mainTools(user, { ended: false, sent: 0, origin: fired ? 'reminder' : 'reply', channel: 'whatsapp', ...(fired ? { fired, userScheduled: true } : {}) }).find((t) => t.name === 'start_task')!
  const out = String(await start.run({ title: 'Buy the Pegasus when back', instructions }))
  const task = (await tasks.byId(out.match(/^Task (\S+) started/)![1]!))!
  const state = { stop: false, ordered: false, careful: true, finishAttempts: 0, cancelled: false }
  const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const tools = Object.fromEntries((await taskTools(user, task as Task, session, state)).map((t) => [t.name, t]))
  return { task, tools, state }
}
const id = (out: unknown) => String(out).match(/approval(?: id)? ([0-9a-f-]{36})/i)?.[1] ?? ''
// A month from now, as a day in their time zone, and as the ask shows it.
const later = new Date(Date.now() + 30 * 86400_000)
const UNTIL = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(later)
const UNTIL_SHOWN = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' }).format(later)
const yesAhead = { item: 'Nike Pegasus 41, UK 9, 1 pair', seller: 'Nike', max_total: '₹12,000', payment: 'saved_at_merchant', saved_card: 'Visa ending 4242', until: UNTIL }
const buy = { item: 'Nike Pegasus 41, UK 9, 1 pair', seller: 'Nike', total: '₹11,499', payment: 'saved_at_merchant', saved_card: 'Visa ending 4242' }

/** Asks for the yes ahead of time from the main agent, as it would in a chat turn. */
async function askAhead(user: User, input: Record<string, unknown> = yesAhead) {
  const tool = mainTools(user, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }).find((t) => t.name === 'request_advance_purchase_approval')!
  return String(await tool.run(input))
}

test('a yes ahead of time shows exactly what it covers, and needs their own yes', opts, async () => {
  const user = await person()
  const out = await askAhead(user)
  const qid = id(out)
  assert.ok(qid, out)
  assert.equal(wa.transcript(PHONE).at(-1), [
    'Buy it later without asking',
    'Nike Pegasus 41, UK 9, 1 pair',
    'From Nike',
    'Up to ₹12,000 in total',
    'Paying with your Visa ending 4242 saved on Nike',
    `Until ${UNTIL_SHOWN}`,
    '',
    "I'll buy it once, as soon as it can be bought, and tell you when it's done. If it costs more, I'll ask you first. Your bank may still ask you for a code then, especially in India, so keep your phone near. Reply 👍 to say yes now.",
  ].join('\n'))
  for (const said of wa.transcript(PHONE)) assert.doesNotMatch(said, /[;—]|(?<!\d):|:(?!\d)/, said)
  // Not yet said yes: the task asks as usual.
  const { tools, state } = await taskFor(user, `Buy the Pegasus when back. Advance approval id ${qid}.`)
  assert.match(String(await tools.request_purchase_approval!.run({ ...buy, advance_approval_id: qid })), /Approval [0-9a-f-]{36} requested/)
  assert.equal(state.stop, true)
  assert.match(wa.transcript(PHONE).at(-1)!, /^Ready to order\n[\s\S]*\nTotal ₹11,499\n\nI'm checking with you before I buy it\. I'll pay with your Visa ending 4242/)
  // Their 👍 records it, and the assistant is told to set up the watch with its id.
  await applyAnswer(qid, true)
  await events.add(user.id, 'answer', { questionId: qid, yes: true, providerId: 'wa-1', taskResumed: false, kind: 'purchase_ahead' })
  assert.match(await buildContext(user, await events.pending(user.id)), new RegExp(`yes ahead of time to buy it later: set up the watch or schedule that buys it now, with approval id ${qid}`))
  // Nothing in the asks is a card number or the end date in a machine's words.
  assert.doesNotMatch(wa.transcript(PHONE).join('\n'), new RegExp(`${UNTIL}|T\\d\\d:`))
})

test('a yes ahead of time pays with a vault card at once when its security code is saved, and asks for it when not', opts, async () => {
  const user = await person()
  const { vault } = await import('../src/vault/vault.ts')
  const saved = await vault.add(user.id, 'card', 'Visa', { number: '4111111111111111', exp_month: '12', exp_year: '2031', cvv: '737' })
  const qid = id(await askAhead(user, { ...yesAhead, payment: 'vault_card', saved_card: undefined }))
  assert.match(wa.transcript(PHONE).at(-1)!, /\nPaying with your card saved in your vault\n/)
  await applyAnswer(qid, true)
  const { tools, state } = await taskFor(user, `Buy the Pegasus when back. Advance approval id ${qid}.`)
  const out = String(await tools.request_purchase_approval!.run({ ...buy, payment: 'vault_card', saved_card: undefined, card_item_id: saved.id, advance_approval_id: qid }))
  assert.match(out, /Approved ahead of time/)
  assert.equal(state.stop, false, 'no one is asked')
  // A card with no code saved still needs the code from them.
  const other = await person2()
  const plain = await vault.add(other.id, 'card', 'Visa', { number: '4111111111111111', exp_month: '12', exp_year: '2031' })
  const q2 = id(await askAhead(other, { ...yesAhead, payment: 'vault_card', saved_card: undefined }))
  await applyAnswer(q2, true)
  const second = await taskFor(other, `Buy the Pegasus when back. Advance approval id ${q2}.`)
  assert.match(String(await second.tools.request_purchase_approval!.run({ ...buy, payment: 'vault_card', saved_card: undefined, card_item_id: plain.id, advance_approval_id: q2 })), /requested/)
  assert.match(wa.transcript(PHONE2).at(-1)!, /You said yes to this ahead of time, and your card still needs its security code\./)
})

test('a task uses the yes ahead of time once, for the same purchase at no more than they allowed', opts, async () => {
  const user = await person()
  const qid = id(await askAhead(user))
  await applyAnswer(qid, true)
  const { tools, state } = await taskFor(user, `Buy the Pegasus when back. Advance approval id ${qid}.`)
  const out = String(await tools.request_purchase_approval!.run({ ...buy, advance_approval_id: qid }))
  assert.match(out, /Approved ahead of time/)
  assert.equal(state.stop, false, 'no one is asked')
  assert.equal(wa.transcript(PHONE).at(-1), 'Buying Nike Pegasus 41, UK 9, 1 pair from Nike for ₹11,499, as you said yes to ahead of time.')
  await tools.place_order!.run({ approval_id: id(out), target: '#pay' })
  assert.equal(await page.title(), 'ORDERED 1')
  // The first task saw its order placed (its finish checks the page), so Nike is no longer in doubt.
  await q(`UPDATE questions SET meta = meta || '{"outcome":"placed"}' WHERE meta->>'advance' = $1`, [qid])
  // Used: a second task asks again.
  const second = await taskFor(user, `Buy another pair. Advance approval id ${qid}.`)
  assert.match(String(await second.tools.request_purchase_approval!.run({ ...buy, advance_approval_id: qid })), /requested/)
  assert.match(wa.transcript(PHONE).at(-1)!, /\n\nYou said yes to this ahead of time, and that yes was used already, so I'm checking with you\./)
})

test('a yes ahead of time does not cover more than its highest total, another seller, or a day past its end', opts, async () => {
  const user = await person()
  const qid = id(await askAhead(user))
  await applyAnswer(qid, true)
  const { tools } = await taskFor(user, `Advance approval id ${qid}.`)
  assert.match(String(await tools.request_purchase_approval!.run({ ...buy, total: '₹12,999', advance_approval_id: qid })), /requested/)
  assert.match(wa.transcript(PHONE).at(-1)!, /\nTotal ₹12,999\n\nThis costs more than the ₹12,000 you said yes to ahead of time, so I'm checking with you\./)
  assert.match(String(await tools.request_purchase_approval!.run({ ...buy, total: '$140', advance_approval_id: qid })), /requested/, 'another currency is not within it')
  assert.match(String(await tools.request_purchase_approval!.run({ ...buy, seller: 'Foot Locker', advance_approval_id: qid })), /requested/)
  assert.match(wa.transcript(PHONE).at(-1)!, /This is not quite what you said yes to ahead of time/)
  assert.match(String(await tools.request_purchase_approval!.run({ ...buy, payment: 'merchant_wallet', advance_approval_id: qid })), /requested/)

  // Covered when asked, but the page's total at the pay button is over the highest they allowed: asked again.
  const ok = String(await tools.request_purchase_approval!.run({ ...buy, advance_approval_id: qid }))
  await page.setContent(shop('₹12,400'))
  assert.match(String(await tools.place_order!.run({ approval_id: id(ok), target: '#pay' })), /requested/)
  assert.equal(await page.title(), 'Checkout')
  assert.match(wa.transcript(PHONE).at(-1)!, /\nTotal ₹12,400, up from ₹12,000\n/)
  const [left] = await q<{ used: string | null }>(`SELECT meta->>'used' used FROM questions WHERE id = $1`, [qid])
  assert.equal(left!.used, null, 'the yes ahead of time is not used up by a purchase that did not happen')

  // Past its end date.
  await q(`UPDATE questions SET meta = jsonb_set(meta, '{until}', to_jsonb((now() - interval '1 day')::text)) WHERE id = $1`, [qid])
  assert.match(String(await tools.request_purchase_approval!.run({ ...buy, advance_approval_id: qid })), /requested/)
  assert.match(wa.transcript(PHONE).at(-1)!, /Your yes ahead of time has run out, so I'm checking with you\./)
  // Someone else's yes covers nothing of theirs.
  const other = await users.create('+12025550312', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'ahead2@mail.impulse.you' })
  const theirs = await questions.add({ userId: other.id, messageId: '', threadKey: '', text: 'x', kind: 'purchase_ahead', meta: { ...yesAhead, max: '₹12,000', until: '2099-01-01T00:00:00Z' } })
  await questions.answer(theirs, true)
  assert.match(String(await tools.request_purchase_approval!.run({ ...buy, advance_approval_id: theirs })), /requested/)
})

test('the ask ahead of time refuses what it cannot show plainly', opts, async () => {
  const user = await person()
  assert.match(await askAhead(user, { ...yesAhead, max_total: '12000' }), /with its currency/)
  assert.match(await askAhead(user, { ...yesAhead, until: '2001-01-01' }), /a day still to come/)
  assert.match(await askAhead(user, { ...yesAhead, until: '2999-01-01' }), /at most a year/)
  assert.equal(wa.transcript(PHONE).length, 0, 'nothing was asked')
  // A wallet needs no word about a bank's code.
  await askAhead(user, { ...yesAhead, payment: 'merchant_wallet', until: new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10) })
  assert.match(wa.transcript(PHONE).at(-1)!, /\nPaying from your wallet balance on Nike\n[\s\S]*Reply 👍 to say yes now\.$/)
  assert.doesNotMatch(wa.transcript(PHONE).at(-1)!, /bank/)
})

test('a yes ahead of time is used only by the watch it was set up with, never by another task at that shop', opts, async () => {
  const user = await person()
  const qid = id(await askAhead(user))
  await applyAnswer(qid, true)
  const schedule = mainTools(user, { ended: false, sent: 0, origin: 'reply', channel: 'whatsapp' }).find((t) => t.name === 'schedule')!
  const watch = String(await schedule.run({ kind: 'watch', title: 'Pegasus restock', cron: '0 * * * *', instructions: `Check Nike for the Pegasus 41 in UK 9. When it is back, start a task to buy it with advance approval id ${qid}.` })).match(/id (\S+)\)/)![1]!
  // Another watch naming the same yes does not take it over.
  const other = String(await schedule.run({ kind: 'watch', title: 'Nike socks', cron: '0 * * * *', instructions: `Buy socks with advance approval id ${qid}.` })).match(/id (\S+)\)/)![1]!

  // A task the person asked for in chat, at the same shop, naming the same yes: asked as usual.
  const elsewhere = await taskFor(user, `Buy Nike socks. Advance approval id ${qid}.`)
  assert.match(String(await elsewhere.tools.request_purchase_approval!.run({ ...buy, item: 'Nike socks, 3 pairs', total: '₹1,499', advance_approval_id: qid })), /Approval [0-9a-f-]{36} requested/)
  assert.match(wa.transcript(PHONE).at(-1)!, /This is not quite what you said yes to ahead of time, so I'm checking with you\./)
  // Nor one started when the other watch went off.
  const socks = await taskFor(user, `Buy socks. Advance approval id ${qid}.`, [other])
  assert.match(String(await socks.tools.request_purchase_approval!.run({ ...buy, advance_approval_id: qid })), /requested/)

  // The task its own watch starts when it goes off uses it.
  const mine = await taskFor(user, `The Pegasus is back. Buy it with advance approval id ${qid}.`, [watch])
  assert.match(String(await mine.tools.request_purchase_approval!.run({ ...buy, advance_approval_id: qid })), /Approved ahead of time/)
})

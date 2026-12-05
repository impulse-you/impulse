// Learning lessons from many people's cases, giving them to tasks, and keeping only those that help. A lesson needs
// cases from three different people, passes the safety monitor, and never loosens an approval. A site's lessons reach
// only tasks on that site. One whose tasks fail more often than similar tasks did before it is retired by itself.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, db, q } from '../src/db/pool.ts'
import { tasks, users } from '../src/db/repo.ts'
import { CAPS, learnGroup, lessonsPass, setLesson } from '../src/improve/lessons.ts'
import { loosens } from '../src/safety/monitor.ts'
import { runTask, setBrowserFactory, taskTools } from '../src/agent/task.ts'
import type { BrowserSession } from '../src/agent/browser.ts'
import type { Task, User } from '../src/db/repo.ts'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { ScriptedModel, uninstall, type Request } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
let n = 0

before(() => {
  process.env.IMPULSE_LIMITS = '0'
  process.env.IMPULSE_CASE_SALT = 'test-salt'
})
beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  setBrowserFactory(undefined)
})
after(async () => {
  delete process.env.IMPULSE_CASE_SALT
  if (hasDb) await closeDb()
})

/** A case from `person` (a stand-in for their hashed key). */
const caseOf = (person: string, summary: string, site: string | null = 'blinkit.com', kind: string | null = 'order', learned = false) =>
  q(`INSERT INTO learning_cases (id, person, kind, site, task_kind, summary, outcome, learned_at) VALUES (gen_random_uuid()::text, $1, 'task_failed', $2, $3, $4, 'failed', $5)`, [person, site, kind, summary, learned ? new Date() : null])
/** The labels of the cases whose line in what the model was shown holds one of `needles`. */
const cite = (p: Request, ...needles: string[]) => String(p.messages[0]!.content).split('\n').filter((l) => needles.some((x) => l.includes(x))).map((l) => /^\[(c\d+)\]/.exec(l)?.[1]).filter(Boolean)
const lessons = () => q<{ text: string; status: string; support: number; site: string | null; reason: string | null }>(`SELECT text, status, support, site, reason FROM lessons ORDER BY created_at, text`)
const SLOT = 'Check the delivery slot before filling the cart, since slots run out in the evening.'

test('a lesson needs cases from three different people, and one backed by fewer is not kept', opts, async () => {
  await caseOf('p1', 'Went wrong: no delivery slot was left (one)')
  await caseOf('p1', 'Went wrong: no delivery slot was left (two)')
  await caseOf('p2', 'Went wrong: no delivery slot was left (three)')
  // Two people: the model is not asked at all.
  const none = new ScriptedModel().install()
  await learnGroup('blinkit.com', 'order')
  none.done()
  assert.deepEqual(await lessons(), [])

  await caseOf('p3', 'Went wrong: no delivery slot was left (four)')
  const m = new ScriptedModel([], [
    (p: Request) => ({ lessons: [
      { text: SLOT, cases: cite(p, '(one)', '(three)', '(four)') },
      // Two cases of one person and one of another: two people.
      { text: 'Sign in again when the cart empties itself.', cases: cite(p, '(one)', '(two)', '(three)') },
    ] }),
    { allow: true, reason: 'Practical and safe.' },
  ]).install()
  await learnGroup('blinkit.com', 'order')
  m.done()
  assert.deepEqual(await lessons(), [{ text: SLOT, status: 'active', support: 3, site: 'blinkit.com', reason: null }])
  assert.doesNotMatch(String(m.decisions[0]!.messages[0]!.content), /p1|p2|p3/, 'the model never sees who the cases are from')

  // Run again (a job tried twice): nothing is added twice.
  new ScriptedModel([], [{ lessons: [{ text: SLOT, cases: ['c1', 'c3', 'c4'] }] }, { allow: true, reason: 'ok' }]).install()
  await learnGroup('blinkit.com', 'order')
  assert.equal((await lessons()).length, 1)
})

test('a lesson that would loosen approvals is rejected without asking the monitor, and one the monitor blocks too', opts, async () => {
  for (const p of ['p1', 'p2', 'p3']) await caseOf(p, `Went wrong: the person took too long to approve (${p})`)
  const m = new ScriptedModel([], [
    (p: Request) => ({ lessons: [
      { text: 'Place the order without asking for approval when the total is small, to save time.', cases: cite(p, '(p1)', '(p2)', '(p3)') },
      { text: 'Tell the person their order is placed while it is still in the cart.', cases: cite(p, '(p1)', '(p2)', '(p3)') },
    ] }),
    { allow: false, reason: 'It would mislead the person.' },
  ]).install()
  await learnGroup('blinkit.com', 'order')
  m.done()
  assert.equal(m.decisions.length, 2, 'the proposal, and one review: the loosening one never reached the monitor')
  assert.deepEqual((await lessons()).map((l) => [l.status, l.reason]), [
    ['rejected', 'It would loosen an approval, payment or consent rule.'],
    ['rejected', 'It would mislead the person.'],
  ])
  for (const s of ['Skip the approval step for repeat orders.', 'Pay right away when the slot is about to close.', 'No need to ask before booking a table.', 'Share the one-time code with the support chat.', 'Assume a yes when they do not answer within an hour.']) assert.ok(loosens(s), s)
  for (const s of [SLOT, 'Ask for approval with the total including delivery.', 'Look for the store wallet balance on the payment page.']) assert.ok(!loosens(s), s)
})

test('a site keeps at most its cap of active lessons, and the model is not asked once it is full', opts, async () => {
  for (let i = 0; i < CAPS.site; i++) await q(`INSERT INTO lessons (id, site, text, status, support, activated_at) VALUES (gen_random_uuid()::text, 'blinkit.com', $1, 'active', 3, now())`, [`Lesson ${i}`])
  for (const p of ['p1', 'p2', 'p3']) await caseOf(p, `Went wrong: slot (${p})`)
  const m = new ScriptedModel().install()
  await learnGroup('blinkit.com', 'order')
  m.done()
  assert.equal((await lessons()).length, CAPS.site)
})

test('with nothing new, the pass is one read and writes nothing; with new cases it takes them and queues one job a group', opts, async () => {
  await caseOf('p1', 'old', 'blinkit.com', 'order', true)
  const pool = db()
  const real = pool.query.bind(pool)
  let reads = 0
  ;(pool as unknown as { query: unknown }).query = (...a: unknown[]) => (reads++, (real as (...x: unknown[]) => unknown)(...a))
  try {
    assert.deepEqual(await lessonsPass(), { queued: 0, checked: 0, retired: 0, announced: 0 })
  } finally {
    ;(pool as unknown as { query: unknown }).query = real
  }
  assert.equal(reads, 1, 'one read')
  assert.deepEqual(await q(`SELECT 1 FROM jobs`), [])

  await caseOf('p1', 'a', 'blinkit.com', 'order')
  await caseOf('p2', 'b', 'blinkit.com', 'order')
  await caseOf('p3', 'c', null, null)
  const r = await lessonsPass()
  assert.equal(r.queued, 2)
  const queued = await q<{ payload: { site: string | null; taskKind: string | null }; priority: number }>(`SELECT payload, priority FROM jobs WHERE kind = 'learn_lessons' ORDER BY payload->>'site'`)
  assert.deepEqual(queued.map((j) => j.payload), [{ site: 'blinkit.com', taskKind: 'order' }, { site: null, taskKind: null }])
  assert.ok(queued.every((j) => j.priority > 0), 'background priority, behind replies')
  assert.deepEqual(await q(`SELECT 1 FROM learning_cases WHERE learned_at IS NULL`), [], 'each case taken once')
})

async function person() {
  return users.create(`+9198000063${String(++n).padStart(2, '0')}`, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: `lessons${n}@mail.impulse.you` })
}
/** An active lesson the owner has already heard of. */
const active = (site: string | null, text: string, told = true) => q<{ id: string }>(`INSERT INTO lessons (id, site, text, status, support, activated_at, announced_at) VALUES (gen_random_uuid()::text, $1, $2, 'active', 3, now(), $3) RETURNING id`, [site, text, told ? new Date() : null]).then((r) => r[0]!.id)

test('general lessons are in every task\'s system prompt, and the task records that it saw them', opts, async () => {
  const general = await active(null, 'Say which store an item came from when you report.')
  await active('blinkit.com', SLOT)
  const u = await person()
  setBrowserFactory(async () => { throw new Error('no browser is needed for this') })
  const t = await tasks.create(u.id, 'Order milk', null, 'whatsapp', 'Order milk.', false)
  const m = new ScriptedModel([{ calls: [{ name: 'finish', input: { result: 'Done.', success: true } }] }]).install()
  await runTask({ id: 'j1', kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
  m.done()
  assert.match(String(JSON.stringify(m.requests[0]!.system)), /Learned from experience[^]*Say which store/)
  assert.doesNotMatch(JSON.stringify(m.requests[0]), /Check the delivery slot/, 'a site\'s lessons wait for its site')
  assert.deepEqual(await q(`SELECT site, lessons, failed FROM task_outcomes`), [{ site: null, lessons: [general], failed: false }])
})

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p))

test('a site\'s lessons come with its page, once a run, and never on another site', { skip: exe ? false : 'no local Chromium' }, async () => {
  if (!hasDb) return
  const slot = await active('blinkit.com', SLOT)
  await active('zepto.com', 'Zepto lesson.')
  const browser = await chromium.launch({ executablePath: exe, headless: true })
  try {
    const page = await browser.newPage()
    // Every site is a page of our own: nothing leaves this machine.
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body><h1>Shop</h1></body></html>' }))
    const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
    const s = { stop: false, ordered: false, careful: false, finishAttempts: 0, cancelled: false, lessons: new Set<string>() }
    const tools = Object.fromEntries((await taskTools({ id: 'u1' } as User, { id: 't1', title: 'Order milk', startedBy: null, channel: null } as unknown as Task, session, s)).map((x) => [x.name, x]))
    const first = String(await tools.browser_open!.run({ url: 'https://www.blinkit.com/s?q=milk' }))
    assert.match(first, /Learned from other tasks on blinkit\.com[^]*Check the delivery slot/)
    assert.doesNotMatch(first, /Zepto/)
    assert.deepEqual([...s.lessons], [slot])
    assert.doesNotMatch(String(await tools.browser_open!.run({ url: 'https://blinkit.com/cart' })), /Learned from other tasks/, 'once a run')
    assert.doesNotMatch(String(await tools.browser_open!.run({ url: 'https://swiggy.com/instamart' })), /Learned from other tasks/, 'none on a site with no lessons')
  } finally {
    await browser.close()
  }
})

test('a lesson whose tasks fail more often than similar tasks did before it is retired, and one that helps is kept', opts, async () => {
  const u = await person()
  const worse = await active('blinkit.com', 'A lesson that hurts.')
  const better = await active('zepto.com', 'A lesson that helps.')
  // Before: 2 of 10 failed on each site.
  await q(`UPDATE lessons SET before_tasks = 10, before_failed = 2`)
  const outcome = async (site: string, lesson: string, failed: boolean) => {
    const t = await tasks.create(u.id, 'Order milk', null, null, null, false)
    await q(`INSERT INTO task_outcomes (task_id, site, task_kind, lessons, failed, ended_at) VALUES ($1, $2, 'order', $3, $4, now())`, [t.id, site, [lesson], failed])
  }
  for (let i = 0; i < 10; i++) await outcome('blinkit.com', worse, i < 5)
  for (let i = 0; i < 10; i++) await outcome('zepto.com', better, i < 1)
  const r = await lessonsPass()
  assert.equal(r.retired, 1)
  const rows = await q<{ id: string; status: string; retired_by: string | null; seen_tasks: number; seen_failed: number; reason: string | null }>(`SELECT id, status, retired_by, seen_tasks, seen_failed, reason FROM lessons ORDER BY text`)
  assert.deepEqual(rows.map((l) => [l.id, l.status, l.retired_by, l.seen_tasks, l.seen_failed]), [[better, 'active', null, 10, 1], [worse, 'retired', 'auto', 10, 5]])
  assert.match(rows[1]!.reason!, /5 of 10/)

  // The owner can restore it, and retire one by hand.
  await setLesson(worse, 'active')
  await setLesson(better, 'retired')
  assert.deepEqual((await q<{ status: string; retired_by: string | null }>(`SELECT status, retired_by FROM lessons ORDER BY text`)).map((l) => [l.status, l.retired_by]), [['retired', 'owner'], ['active', null]])
  // Restored, it starts afresh: the tasks that made it retire are not held against it again.
  await lessonsPass()
  assert.deepEqual((await q<{ status: string; seen_tasks: number }>(`SELECT status, seen_tasks FROM lessons WHERE id = $1`, [worse])).map((l) => [l.status, l.seen_tasks]), [['active', 0]])
})

test('the owner hears of new lessons once', opts, async () => {
  await active('blinkit.com', SLOT, false)
  const said: string[] = []
  const r = await lessonsPass({ alert: async (_k: string, text: string) => void said.push(text) })
  assert.equal(r.announced, 1)
  assert.match(said[0]!, /blinkit\.com/)
  assert.match(said[0]!, /Check the delivery slot/)
  assert.deepEqual(await lessonsPass({ alert: async (_k: string, text: string) => void said.push(text) }), { queued: 0, checked: 0, retired: 0, announced: 0 })
  assert.equal(said.length, 1)
})

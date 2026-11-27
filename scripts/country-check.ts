// Live check that the real task agent goes online from the right country for the job, on real sites:
// real Claude, a real cloud browser, the test database. Nothing is ordered and nobody is signed in.
// Usage: node --env-file=.env scripts/country-check.ts [scenario names, comma separated]
// Each scenario takes two to six minutes and well under a dollar.
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { Sandbox } from 'e2b'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { PgSandboxRegistry, identities, tasks, users } from '../src/db/repo.ts'
import { runTask } from '../src/agent/task.ts'
import { countryOfProxy } from '../src/computer/e2b.ts'
import { closeDb, q } from '../src/db/pool.ts'

interface Scenario {
  name: string
  home: string
  phone: string
  timeZone: string
  ask: string
  /** Where the browser should be when the task ends. */
  expect: string
  /** What the answer must contain. */
  answer: RegExp
  /** For a task that stops to ask the person: what they say. The browser must stay put while it waits. */
  reply?: string
}
const all: Scenario[] = [
  {
    name: 'home', home: 'IN', phone: '+919800000201', timeZone: 'Asia/Kolkata', expect: 'IN', answer: /₹|Rs\.?|rupee/i,
    ask: 'On Zepto (zepto.com), what does a 4-pack of Maggi Double Masala noodles cost? Do not log in or order anything; just tell me the price.',
  },
  {
    name: 'travelling', home: 'IN', phone: '+919800000202', timeZone: 'Asia/Kolkata', expect: 'US', answer: /\d{3,5} [A-Z]/,
    ask: 'I am in Dallas, Texas this week. Using the store locator on 7-eleven.com, give me the street address of a 7-Eleven near downtown Dallas.',
  },
  {
    name: 'abroad-from-us', home: 'US', phone: '+12025550203', timeZone: 'America/New_York', expect: 'IN', answer: /₹|Rs\.?|rupee/i,
    ask: 'My parents live in Bengaluru. On Zepto (zepto.com), what does a 4-pack of Maggi noodles cost there? Do not log in or order; just the price.',
  },
  {
    name: 'same-everywhere', home: 'IN', phone: '+919800000204', timeZone: 'Asia/Kolkata', expect: 'IN', answer: /\w{12,}/,
    ask: 'What is the featured article on the English Wikipedia main page (en.wikipedia.org) today? One sentence.',
  },
  {
    name: 'store-per-country', home: 'IN', phone: '+919800000205', timeZone: 'Asia/Kolkata', expect: 'US', answer: /\$\s?\d/,
    ask: 'I am staying at a hotel in New York this week. On Amazon, what does a pack of Duracell AA batteries cost, for delivery to me here? Do not sign in or order; just one product and its price.',
  },
  {
    name: 'resumed-abroad', home: 'IN', phone: '+919800000206', timeZone: 'Asia/Kolkata', expect: 'US', answer: /\d{3,5} [A-Z]/, reply: 'The first one you found.',
    ask: 'I am in Chicago this week. Using the store locator on 7-eleven.com, find two 7-Eleven stores near the Loop, then ask me which one I want, and after I answer give me the full street address of that one.',
  },
]
const names = process.argv[2] ? process.argv[2].split(',') : undefined
const chosen = names ? all.filter((s) => names.includes(s.name)) : all
const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
const apiKey = process.env.E2B_API_KEY as string

async function where(userId: string): Promise<{ id?: string; country: string }> {
  const id = await new PgSandboxRegistry().primary(userId, 'browser')
  if (!id) return { country: 'no browser used' }
  const info = (await Sandbox.getInfo(id, { apiKey })) as { network?: { egressProxy?: { username?: string } } }
  return { id, country: countryOfProxy(info.network?.egressProxy?.username) ?? '?' }
}

let failed = 0
for (const s of chosen) {
  await wipe()
  const u = await users.create(s.phone, { country: s.home, timeZone: s.timeZone, status: 'active', agentEmail: 'cc' + s.phone.slice(-3) + '@mail.impulse.you' })
  await users.update(u.id, { name: 'Test User' })
  await identities.upsert(u.id, 'whatsapp', s.phone)
  const t = await tasks.create(u.id, s.name, null, 'whatsapp', s.ask)
  const t0 = Date.now()
  let extra = ''
  let wrong = false
  try {
    await runTask({ id: 'j1', kind: 'task_run', userId: u.id, payload: { taskId: t.id }, attempts: 1 })
    if (s.reply) {
      const mid = await tasks.byId(t.id)
      const at = await where(u.id)
      wrong = mid?.status !== 'waiting_on_user' || at.country !== s.expect
      extra = '; while waiting for the person: ' + mid?.status + ', browser in ' + at.country
      await runTask({ id: 'j2', kind: 'task_run', userId: u.id, payload: { taskId: t.id, resume: 'They answered: ' + s.reply }, attempts: 1 })
    }
  } catch (e) {
    wrong = true
    extra += '; threw: ' + (e as Error).message.split('\n')[0]
  }
  const done = await tasks.byId(t.id)
  const at = await where(u.id)
  const rows = await q<{ usd: string }>('SELECT round(coalesce(sum(usd), 0)::numeric, 2) AS usd FROM spend')
  const ok = done?.status === 'done' && at.country === s.expect && s.answer.test(done.result ?? '') && !wrong
  if (!ok) failed++
  const secs = Math.round((Date.now() - t0) / 1000)
  console.log((ok ? 'ok   ' : 'FAIL ') + s.name + ': home ' + s.home + ', browser ended in ' + at.country + ' (expected ' + s.expect + '); ' + done?.status + ' in ' + secs + ' s, USD ' + rows[0]?.usd + extra)
  console.log('     answer: ' + (done?.result ?? '').replace(/\s+/g, ' ').slice(0, 260))
  if (!ok) console.log('     notes: ' + (done?.notes ?? '').replace(/\s+/g, ' ').slice(0, 500))
  if (at.id) await Sandbox.kill(at.id, { apiKey }).catch(() => {})
}
await closeDb()
console.log(failed ? 'FAIL: ' + failed + ' of ' + chosen.length : 'PASS: all ' + chosen.length)
process.exit(failed ? 1 : 0)

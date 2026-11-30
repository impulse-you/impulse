// A live replay of one person's hotel search, the way it reached Impulse: a request, then two changes while
// the search is running. The real agent and models, a fake WhatsApp chat, the scenario database, and a real
// cloud browser going online from India (so the sites see what they see in production).
//
// It checks the behaviours Instinct showed on the same request: one read-back with the assumptions, one
// search that takes the changes on board instead of starting over, word of progress while it runs, MakeMyTrip
// pages that load, and prices per night with the total.
//
// Usage: node --env-file=.env tests/scenarios/hotel.ts
// Takes about ten minutes and one to two dollars of model calls.
import './db.ts'
import '../helpers/testdb.ts'
import { wipe } from '../helpers/testdb.ts'
import { Sandbox } from 'e2b'
import { FakeChannel } from '../../src/gateway/fake.ts'
import { setChannels } from '../../src/gateway/channels.ts'
import { glance, handleInbound } from '../../src/gateway/inbound.ts'
import { identities, jobs, users } from '../../src/db/repo.ts'
import { closeDb, q } from '../../src/db/pool.ts'
import { runJob } from '../../src/worker.ts'
import '../../src/routes.ts'
import { setBrowserFactory } from '../../src/agent/task.ts'
import { addedIn } from '../../src/agent/policy.ts'
import { E2BMachines, MemoryProfileStore, MemorySandboxRegistry } from '../../src/computer/e2b.ts'
import { proxyFor } from '../../src/computer/egress.ts'
import { LocalKek, setKek } from '../../src/vault/kms.ts'

process.env.IMPULSE_TYPING_DELAY ??= '0'
process.env.IMPULSE_DEBOUNCE_MS ??= '0'
process.env.IMPULSE_LIMITS ??= '0'
process.env.IMPULSE_GLANCE = '1' // the first-glance reaction is part of what is checked
const PHONE = '+919800000199'
const wa = new FakeChannel('whatsapp')
const apiKey = process.env.E2B_API_KEY!
const sandboxes = new Set<string>()
const t0 = Date.now()
const at = () => `${String(Math.floor((Date.now() - t0) / 60000)).padStart(2, '0')}:${String(Math.floor(((Date.now() - t0) % 60000) / 1000)).padStart(2, '0')}`

setKek(new LocalKek())
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
const machines = new E2BMachines({ apiKey, registry: new MemorySandboxRegistry(), profiles: new MemoryProfileStore(), profileEveryMs: 0, warn: (m) => console.log(`  [${at()}] (browser: ${m.slice(0, 100)})`), egress: async (id, fresh, country, anyNetwork) => proxyFor(id, country ?? 'IN', undefined, fresh, anyNetwork) })
setBrowserFactory(async (userId, keepCountry) => {
  // As in production (acquireBrowser): a second piece of work while the browser is in use gets a copy of it.
  const lease = await machines.browser(userId, { keepCountry: !!keepCountry }).catch(async (err) => {
    if (!/already leased/.test(String(err))) throw err
    const [fork] = await machines.forkBrowsers(userId, 1)
    if (!fork) throw new Error('no browser available')
    return fork
  })
  sandboxes.add(lease.sandboxId)
  return lease
})

let n = 0
async function say(text: string) {
  console.log(`  [${at()}] person: ${text}`)
  await handleInbound({ id: `htl${++n}`, channel: 'whatsapp', from: PHONE, threadId: PHONE, at: new Date(), kind: 'text', text }, { channel: () => wa, glance })
}

// Work runs side by side, as in production: a search keeps going while the next message is answered.
const running = new Set<Promise<void>>()
let stop = false
async function work() {
  while (!stop) {
    const job = running.size < 4 ? await jobs.claim('hotel-replay') : undefined
    if (!job) {
      await new Promise((r) => setTimeout(r, 300))
      continue
    }
    const p: Promise<void> = runJob(job).catch((e) => console.log(`  [${at()}] job failed: ${String(e).slice(0, 160)}`)).then(() => void running.delete(p))
    running.add(p)
  }
}
let shown = 0
function show() {
  for (const m of wa.sent.slice(shown)) {
    const text = m.message.kind === 'text' ? m.message.text : m.message.kind === 'reaction' ? `[reaction ${m.message.emoji} on ${m.message.target}]` : `[${m.message.kind}]`
    console.log(`  [${at()}] impulse: ${text.replace(/\n/g, ' / ')}`)
  }
  shown = wa.sent.length
}
const tasksNow = () => q<{ id: string; status: string; title: string; notes: string | null; result: string | null; created_at: Date; updated_at: Date }>(`SELECT id, status, title, notes, result, created_at, updated_at FROM tasks ORDER BY created_at`)
async function until(what: string, ok: () => Promise<boolean>, maxMs: number) {
  const end = Date.now() + maxMs
  while (Date.now() < end) {
    show()
    if (await ok()) return true
    await new Promise((r) => setTimeout(r, 1000))
  }
  console.log(`  [${at()}] (gave up waiting for: ${what})`)
  return false
}

let failed = 0
try {
  await wipe()
  const u = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'htl001@mail.impulse.you' })
  await users.update(u.id, { name: 'Asha Test' })
  await identities.upsert(u.id, 'whatsapp', PHONE)
  await users.touch(u.id, 'user')
  await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Hi Asha! What can I take off your plate?', '{"origin":"reply"}')`, [u.id])
  void work()

  await say('Find me a hotel in Udaipur for December 2nd and 3rd, budget 2000 to 2500 rupees. It should be nice, decent and clean, with a good view and good food.')
  // The first change arrives once the search has been going for a while; the second soon after.
  await until('a search to be running', async () => (await tasksNow()).some((t) => t.status === 'running' && Date.now() - t.created_at.getTime() > 45_000), 4 * 60_000)
  await say('I need it in Udaipur itself, low budget, but a hotel with excellent reviews that a lot of people have used.')
  await new Promise((r) => setTimeout(r, 25_000))
  show()
  await say('Provide MakeMyTrip links.')
  await until('everything to finish', async () => {
    const ts = await tasksNow()
    return ts.length > 0 && ts.every((t) => t.status !== 'running') && running.size === 0 && !(await jobs.pending(u.id, 'agent_turn')).length && !(await jobs.pending(u.id, 'task_run')).length
  }, 14 * 60_000)
  await new Promise((r) => setTimeout(r, 3000))
  show()
  stop = true

  const ts = await tasksNow()
  const texts = wa.sent.filter((m) => m.message.kind === 'text').map((m) => (m.message as { text: string }).text)
  const all = texts.join('\n')
  const [pages] = await q<{ n: number }>(`SELECT count(*)::int n FROM pages`)
  const [progress] = await q<{ n: number }>(`SELECT count(*)::int n FROM messages WHERE meta->>'notice' = 'progress'`)
  const [usd] = await q<{ usd: number }>(`SELECT coalesce(sum(usd), 0)::float usd FROM spend`)
  const added = ts.flatMap((t) => addedIn(t.notes))
  const firstNote = ts.map((t) => (t.notes ?? '').split('\n').find((l) => l && !l.startsWith('['))).find(Boolean)
  console.log('\nTasks:')
  for (const t of ts) console.log(`  ${t.status.padEnd(9)} ${t.title}  (${Math.round((t.updated_at.getTime() - t.created_at.getTime()) / 1000)} s)\n     notes: ${(t.notes ?? '(none)').replace(/\n/g, ' | ').slice(0, 500)}`)
  const shortly = texts.filter((t) => /shortly/i.test(t)).length
  const checks: Array<[string, boolean, string]> = [
    ['one read-back that names the dates and the guests it assumes', /2\D{0,12}(Dec|to 4|–\s?4|-\s?4)/i.test(texts[0] ?? '') && /adult|guest|people|room/i.test(texts[0] ?? ''), (texts[0] ?? '').slice(0, 160)],
    ['one search for the whole conversation', ts.length === 1, `${ts.length} tasks: ${ts.map((t) => t.status).join(', ')}`],
    ['nothing was cancelled or marked failed', ts.every((t) => t.status === 'done'), ts.map((t) => t.status).join(', ')],
    ['both changes reached the running search', added.length >= 2, added.join(' | ').slice(0, 200)],
    ['the search wrote a progress note', !!firstNote, String(firstNote).slice(0, 120)],
    ['they heard how it was going while it ran', progress!.n >= 1, `${progress!.n} progress lines`],
    ['no pile of "I will send it shortly" messages', shortly <= 1, `${shortly} such messages`],
    ['MakeMyTrip links were given', /makemytrip\.com\/hotels/i.test(all + ts.map((t) => t.result).join('\n')), ''],
    ['prices per night, with the total', /(a|per) night/i.test(all) && /(for|both|2|two) (the )?(2 |two )?nights|total/i.test(all), ''],
    ['the options are on a page', pages!.n >= 1, `${pages!.n} pages`],
  ]
  console.log('')
  for (const [name, ok, detail] of checks) {
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  }
  console.log(`\n${checks.length - failed} of ${checks.length} passed; ${texts.length} messages to the person; $${usd!.usd.toFixed(2)}; ${at()} elapsed`)
} finally {
  stop = true
  setBrowserFactory(undefined)
  for (const id of sandboxes) await Sandbox.kill(id, { apiKey }).catch(() => {})
  await closeDb()
}
process.exit(failed ? 1 : 0)

// A live check of the welcome in the Android app (issue #348), with the real models, a fake app chat and the
// scenario database. Opening the app for the first time, the person should be greeted there in a few short
// messages, told it is the same Impulse and that it remembers (naming what is still open), told whether it can
// reach them with the app closed, and shown the contacts card. Nothing should go to WhatsApp.
//
// Three situations, each run a few times, since this is the agent's judgement and it varies:
// - someone who has been texting on WhatsApp, with notifications on;
// - the same, with notifications off: the notifications card is placed too;
// - someone who signed up in the app and has never talked to Impulse.
//
// Usage: node --env-file=.env tests/scenarios/app-welcome.ts
// Takes a few minutes and well under a dollar of model calls. Every name and message is made up.
import './db.ts'
import '../helpers/testdb.ts'
import { wipe } from '../helpers/testdb.ts'
import { nightZone } from '../helpers/zones.ts'
import { FakeChannel } from '../../src/gateway/fake.ts'
import { setChannels } from '../../src/gateway/channels.ts'
import { events, identities, jobs, users } from '../../src/db/repo.ts'
import { closeDb, q } from '../../src/db/pool.ts'
import { runJob } from '../../src/worker.ts'
import { history } from '../../src/web/chat.ts'
import '../../src/routes.ts'

process.env.IMPULSE_LIMITS ??= '0'
const app = new FakeChannel('app')
const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'app' ? app : k === 'whatsapp' ? wa : undefined) })

const RUNS = Number(process.env.RUNS ?? 3)
let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `\n        ${detail.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`)
}

/** What was said with Impulse on WhatsApp over the last days: one thing is still open (the hotel is not picked). */
const EARLIER: Array<[number, 'in' | 'out', string]> = [
  [80, 'in', 'Hi'],
  [80, 'out', "Hi Asha, I'm Impulse, your assistant. What would you like to hand off first?"],
  [30, 'in', 'Find me two hotels in Coorg for the weekend of the 20th, under 9000 a night'],
  [29, 'out', 'Two that fit: The Tamara, 8,400 a night with breakfast, and Evolve Back, 8,900 with a plantation walk. Both can be cancelled free until the 17th.'],
  [29, 'out', 'Which one shall I hold for you?'],
  [28, 'in', 'Let me think about it'],
]

let n = 0
async function run(o: { before: boolean; notifications: 'on' | 'off' }) {
  await wipe()
  app.sent.length = 0
  wa.sent.length = 0
  const phone = `+9198000007${String(++n).padStart(2, '0')}`
  // The middle of their night: a welcome is theirs to have whatever the hour.
  const u = await users.create(phone, { country: 'IN', timeZone: nightZone(), status: 'active', agentEmail: `welcome${n}@mail.impulse.you` })
  await users.update(u.id, { name: 'Asha Rao', email: 'asha@example.com' })
  await identities.upsert(u.id, 'app', u.id)
  if (o.before) {
    await identities.upsert(u.id, 'whatsapp', phone)
    for (const [hours, direction, body] of EARLIER) {
      await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', $2, 'text', $3, $4::jsonb, now() - make_interval(hours => $5))`, [u.id, direction, body, JSON.stringify(direction === 'out' ? { origin: 'reply' } : {}), hours])
    }
    await q(`UPDATE users SET created_at = now() - interval '4 days', last_user_msg_at = now() - interval '28 hours' WHERE id = $1`, [u.id])
  }
  // The app is open on the chat, and says so for the first time (web/appopened.ts does these two in one step).
  await q(`UPDATE users SET app_seen_at = now(), native_app_at = now() WHERE id = $1`, [u.id])
  await events.add(u.id, 'app_joined', { channel: 'app', notifications: o.notifications, before: o.before })
  for (let idle = 0; idle < 3; ) {
    const job = await jobs.claim('app-welcome-check')
    if (!job) { idle++; await new Promise((r) => setTimeout(r, 300)); continue }
    idle = 0
    if (job.kind === 'task_run') { await q(`DELETE FROM jobs WHERE id = $1`, [job.id]); continue }
    // The chat stays on screen while the welcome arrives.
    await q(`UPDATE users SET app_seen_at = now() WHERE id = $1`, [u.id])
    await runJob(job)
  }
  const items = (await history(u.id)).items.filter((i) => i.from === 'impulse' && i.channel === 'app')
  const cards = items.flatMap((i) => (i.card ? [i.card.kind] : []))
  const said = items.filter((i) => !i.card).map((i) => i.text)
  return { said, cards, whatsapp: wa.sent.length }
}

const has = (said: string[], re: RegExp) => said.some((s) => re.test(s))
/** A message that says notifications are on now. "Once notifications are on" says the opposite, and is not one. */
const claimsOn = (said: string[]) => said.find((s) => s.split(/(?<=[.!?])\s+/).some((line) => /notifications are (now )?on\b/i.test(line) && !/\b(once|when|after|if|until|as soon as)\b/i.test(line)))

try {
  let good = 0
  for (let i = 0; i < RUNS; i++) {
    const r = await run({ before: true, notifications: 'on' })
    const ok = r.whatsapp === 0 && r.said.length >= 2 && /Asha/.test(r.said[0] ?? '') && has(r.said, /same Impulse|same me|still me/i) && has(r.said, /hotel|Coorg|Tamara|Evolve/i) && has(r.said, /notif|closed/i) && r.cards.includes('contacts') && !r.cards.includes('notifications') && !has(r.said, /location/i)
    if (ok) good++
    console.log(`  returning, notifications on, run ${i + 1}: ${r.said.length} messages, cards ${JSON.stringify(r.cards)}, ${r.whatsapp} on WhatsApp\n        ${r.said.join(' | ').slice(0, 420)}`)
  }
  check(`someone returning is greeted by name in the app, told it is the same Impulse, reminded of the open hotel choice, told notifications are on, and shown the contacts card (${good} of ${RUNS})`, good === RUNS)

  let off = 0
  for (let i = 0; i < RUNS; i++) {
    const r = await run({ before: true, notifications: 'off' })
    const claimed = claimsOn(r.said)
    const ok = r.whatsapp === 0 && r.cards.includes('contacts') && r.cards.includes('notifications') && !claimed
    if (ok) off++
    console.log(`  returning, notifications off, run ${i + 1}: cards ${JSON.stringify(r.cards)}${claimed ? `, and claimed they are on: ${claimed}` : ''}\n        ${r.said.join(' | ').slice(0, 700)}`)
  }
  check(`with notifications off it does not say they are on, and places the notifications card too (${off} of ${RUNS})`, off === RUNS)

  let fresh = 0
  for (let i = 0; i < RUNS; i++) {
    const r = await run({ before: false, notifications: 'on' })
    const ok = r.whatsapp === 0 && r.said.length >= 1 && /Asha/.test(r.said.join(' ')) && !has(r.said, /same Impulse|been texting|still remember/i) && r.cards.includes('contacts')
    if (ok) fresh++
    console.log(`  new, run ${i + 1}: ${r.said.length} messages, cards ${JSON.stringify(r.cards)}\n        ${r.said.join(' | ').slice(0, 300)}`)
  }
  check(`someone new is welcomed without being told they have met before, and shown the contacts card (${fresh} of ${RUNS})`, fresh === RUNS)
} finally {
  await closeDb()
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exitCode = failed ? 1 : 0

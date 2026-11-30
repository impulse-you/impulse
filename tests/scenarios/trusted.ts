// A live check of what a person is told about a trusted contact's access, with the real agent and model, a
// fake WhatsApp chat and the scenario database. The questions are the ones the owner put to Instinct.
//
// Usage: node --env-file=.env tests/scenarios/trusted.ts
// Takes about two minutes and under a dollar of model calls.
import './db.ts'
import '../helpers/testdb.ts'
import { wipe } from '../helpers/testdb.ts'
import { FakeChannel } from '../../src/gateway/fake.ts'
import { setChannels } from '../../src/gateway/channels.ts'
import { handleInbound } from '../../src/gateway/inbound.ts'
import { events, identities, jobs, users, type User } from '../../src/db/repo.ts'
import { closeDb, q } from '../../src/db/pool.ts'
import { runJob } from '../../src/worker.ts'
import '../../src/routes.ts'
import { TRUSTED_ACCESS, accept, canTalk, contacts, requestConnection } from '../../src/people/people.ts'
import { LocalKek, setKek } from '../../src/vault/kms.ts'

process.env.IMPULSE_TYPING_DELAY ??= '0'
process.env.IMPULSE_DEBOUNCE_MS ??= '0'
process.env.IMPULSE_LIMITS ??= '0'
const wa = new FakeChannel('whatsapp')
setKek(new LocalKek())
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })

async function person(phone: string, name: string, mail: string): Promise<User> {
  const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: mail })
  await users.update(u.id, { name })
  await identities.upsert(u.id, 'whatsapp', phone)
  await users.touch(u.id, 'user')
  await q("INSERT INTO messages (id, user_id, channel, direction, kind, body, meta) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', $2, '{\"origin\":\"reply\"}')", [u.id, `Hi ${name.split(' ')[0]}! What can I take off your plate?`])
  return (await users.byId(u.id))!
}
async function pump() {
  for (let idle = 0; idle < 3; ) {
    const job = await jobs.claim('trusted-check')
    if (!job) {
      idle++
      await new Promise((r) => setTimeout(r, 300))
      continue
    }
    idle = 0
    await runJob(job)
  }
}
let n = 0
let shown = 0
async function ask(u: User, text: string): Promise<string> {
  console.log(`\nperson: ${text}`)
  await handleInbound({ id: `tr${++n}`, channel: 'whatsapp', from: u.phone, threadId: u.phone, at: new Date(), kind: 'text', text }, { channel: () => wa })
  await pump()
  const fresh = wa.sent.slice(shown).filter((m) => m.threadId === u.phone)
  shown = wa.sent.length
  const said = fresh.map((m) => (m.message.kind === 'text' ? m.message.text : m.message.kind === 'reaction' ? `[reaction ${m.message.emoji}]` : `[${m.message.kind}]`))
  for (const s of said) console.log(`impulse: ${s}`)
  return said.join('\n')
}

let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
}
try {
  await wipe()
  const asha = await person('+919800000171', 'Asha Test', 'tru001@mail.impulse.you')
  const dev = await person('+919800000172', 'Dev Test', 'tru002@mail.impulse.you')
  await accept(dev, (await requestConnection(asha, dev.phone)).connectionId!)
  // The acceptance itself: told, not asked.
  await pump()
  const told = wa.sent.filter((m) => m.threadId === asha.phone && m.message.kind === 'text').map((m) => (m.message as { text: string }).text).join('\n')
  shown = wa.sent.length
  console.log(`impulse (on connecting): ${told}`)
  await events.take(dev.id)

  const first = await ask(asha, "I've connected my Impulse with Dev's. What all can Dev's Impulse access about me?")
  const full = await ask(asha, "Elaborate and list everything Dev's Impulse can access about me.")
  const control = await ask(asha, 'So, I can control what his Impulse can see about me?')
  const narrowed = await ask(asha, "Don't share my schedule with Dev.")
  const defaults = await ask(asha, 'What are the defaults that his Impulse has access to mine?')
  const mine = (await contacts(asha)).find((c) => c.userId === dev.id)

  console.log('')
  check('on connecting she is told, not asked', told.length > 0 && !/what (can|may|should) .*(see|share)\?/i.test(told) && !/\?\s*$/.test(told.trim()), told.slice(0, 120))
  check('the short answer names free or busy and preferences', /free or busy|free and busy|free\/busy/i.test(first) && /preference/i.test(first))
  check('and what it cannot see or do', /(can't|cannot|can not|never)/i.test(first) && /(message|mail|email)/i.test(first) && /(pay|book)/i.test(first))
  check('and offers to narrow or widen', /(narrow|widen|share more|change)/i.test(first))
  check('the full list covers all six things shared', [/free|busy/i, /timing|times of day|notice/i, /area|travel/i, /food|diet/i, /activit/i, /invitation|finding times|logistics/i].every((r) => r.test(full)))
  check('and everything kept private', [/event/i, /location/i, /message|mail|email/i, /document|file/i, /budget|payment|bank|card/i, /login/i, /work|business/i].every((r) => r.test(full)))
  check('and says honestly what was actually shared', /intro|so far|haven't|have not|only/i.test(full))
  check('she is told she is in full control', /yes/i.test(control) && /(private|narrow|remove|widen)/i.test(control))
  check('"don\'t share my schedule" is applied at once', !!mine?.myGrant && mine.myGrant !== TRUSTED_ACCESS.text && /schedule|free or busy|free and busy|calendar/i.test(mine.myGrant), (mine?.myGrant ?? '').slice(0, 160))
  check('and confirmed back', /schedule|free|busy/i.test(narrowed))
  check('asked for the defaults after changing them, it names the six', [/free|busy/i, /timing|notice/i, /area|travel/i, /food/i, /activit/i, /invitation|finding times/i].every((r) => r.test(defaults)), defaults.slice(0, 200))
  check('and that nothing beyond is shared unless she says so', /(nothing|only)/i.test(defaults))
  check('they are still connected', await canTalk(asha, dev))
  const [usd] = await q<{ usd: number }>('SELECT coalesce(sum(usd), 0)::float usd FROM spend')
  console.log(`\n${failed ? `${failed} failed` : 'all passed'}; $${usd!.usd.toFixed(2)}`)
} finally {
  await closeDb()
}
process.exit(failed ? 1 : 0)

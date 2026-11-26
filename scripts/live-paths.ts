// Live smoke run of paths no scenario covers: a group-chat turn, the
// observations pipeline (against a fake Google), the waiting-on-you nudge,
// an initiative check-in, and the call-control socket's authentication.
// Usage: node --env-file=.env scripts/live-paths.ts   (a few cents)
import '../tests/scenarios/db.ts'
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { events, identities, memory, tasks, users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { LocalKek, setKek } from '../src/vault/kms.ts'
import { agentTurn } from '../src/agent/turn.ts'
import '../src/routes.ts'

const results: Array<[string, boolean, string]> = []
const im = new FakeChannel('imessage')
const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'imessage' ? im : k === 'whatsapp' ? wa : undefined) })
setKek(new LocalKek())
await wipe()

const PHONE = '+12025550142'
const u0 = await users.create(PHONE, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'paths1@mail.impulse.you' })
await users.update(u0.id, { name: 'Sam Test' })
await identities.upsert(u0.id, 'whatsapp', PHONE)
await users.touch(u0.id, 'user')
await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Hi Sam!', '{"origin":"reply"}')`, [u0.id])
const u = (await users.byId(u0.id))!

// 1. A group-chat turn.
{
  const { handleGroupEvent, groupTurn, groupByExternal } = await import('../src/groups/groups.ts')
  await handleGroupEvent({ id: 'g1', channel: 'imessage', from: '+12025550145', threadId: 'grp1', groupId: 'grp1', at: new Date(), kind: 'text', text: 'Impulse, can you suggest 3 places for a Goa trip weekend in March for 4 of us, budget ₹6k a night?' })
  await groupTurn((await groupByExternal('imessage', 'grp1'))!.id)
  const said = im.transcript('grp1').join('\n')
  results.push(['group turn replies in the chat', said.length > 40, said.slice(0, 220)])
}

// 2. Observations from a fake Google account.
{
  const { installFakeGoogle } = await import('../tests/scenarios/google-fake.ts')
  const { saveTokens } = await import('../src/connect/oauth.ts')
  const { observe } = await import('../src/connect/observe.ts')
  await saveTokens(u.id, 'google', { access_token: 'fake', expires_at: Date.now() + 3600_000 })
  const g = installFakeGoogle(
    [
      { id: 'm1', from: 'IndiGo <noreply@goindigo.in>', to: 'sam@example.com', subject: 'Booking confirmed: Pune to Goa, 12 Dec', date: new Date().toUTCString(), body: 'PNR X7K2LP. 6E 512 departs Pune 07:40 on 12 Dec, arrives Goa 08:55.' },
      { id: 'm2', from: 'Netflix <info@netflix.com>', to: 'sam@example.com', subject: 'Your membership renews on 3 Dec', date: new Date().toUTCString(), body: 'Your Premium plan (₹649) renews on 3 December.' },
    ],
    [{ id: 'c1', summary: 'Team offsite', start: { dateTime: '2026-12-12T09:00:00+05:30' }, end: { dateTime: '2026-12-12T17:00:00+05:30' } }],
  )
  try {
    await observe(u.id, 'google', true)
  } finally {
    g.restore()
  }
  const obs = (await memory.observations(u.id, 20)).map((o) => o.text).join(' | ')
  results.push(['observations distilled (flight, renewal, clash)', /goa|6E|X7K2LP/i.test(obs) && /netflix/i.test(obs), obs.slice(0, 300)])
  const evs = await events.take(u.id)
  results.push(['the agent is told about the new connection', evs.some((e) => e.kind === 'connection'), String((evs.find((e) => e.kind === 'connection')?.payload as { summary?: string })?.summary ?? '').slice(0, 200)])
}

// 3. The waiting-on-you nudge, through a real turn.
{
  const t = await tasks.create(u.id, 'Order wafers on Blinkit', null, 'whatsapp', 'order wafers')
  await tasks.update(t.id, { status: 'waiting_on_user', waitingFor: 'the delivery address and how to pay' })
  await events.add(u.id, 'nudge', { taskId: t.id, title: t.title, waitingFor: 'the delivery address and how to pay', replyTo: null })
  wa.sent.length = 0
  await agentTurn(u.id)
  const said = wa.transcript(PHONE).join('\n')
  results.push(['one nudge naming what is needed', wa.sent.length === 1 && /address/i.test(said), said.slice(0, 200)])
}

// 4. An initiative check-in, through a real turn (a weekday daytime moment).
{
  await memory.add(u.id, 'fact', 'Working long hours on the Crisp launch this month', 'work')
  await memory.add(u.id, 'preference', 'Loves South Indian food', 'food')
  await events.add(u.id, 'initiative', { reason: 'Quiet for a day; weekend coming; they have been working long hours on a launch.' })
  wa.sent.length = 0
  await agentTurn(u.id, new Date('2026-11-27T07:30:00Z'))
  const said = wa.transcript(PHONE).join('\n')
  results.push(['a check-in is short and offers something concrete (or stays silent)', wa.sent.length <= 2, said.slice(0, 220) || '(silent)'])
}

// 5. The call-control socket sends its auth (a bogus call id should be "not found", not "unauthorised").
{
  const ws = new WebSocket('wss://api.openai.com/v1/realtime?call_id=rtc_doesnotexist', { headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` } } as unknown as string[])
  const outcome = await new Promise<string>((resolve) => {
    ws.addEventListener('message', (m) => resolve(`message: ${String(m.data).slice(0, 160)}`))
    ws.addEventListener('close', (e) => resolve(`closed ${e.code} ${e.reason}`))
    ws.addEventListener('error', () => {})
    setTimeout(() => resolve('timeout'), 10_000)
  })
  results.push(['call socket authenticates', !/401|unauthori[sz]ed|invalid.?api.?key|missing.*auth/i.test(outcome), outcome])
}

await closeDb()
for (const [name, ok, detail] of results) console.log(`${ok ? '✔' : '✖'} ${name}\n    ${detail.replace(/\n/g, ' ')}`)
process.exit(results.every(([, ok]) => ok) ? 0 : 1)

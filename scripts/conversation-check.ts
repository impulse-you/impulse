// Replays a fixed conversation against the real agent and scores each reply:
// length and message count by rule, and content by a judge model against the
// turn's expectation plus the standing rules (answer first, answer what was
// asked, never repeat an ask). Run after any change to the prompt or context.
// Usage: node --env-file=.env scripts/conversation-check.ts [name]   (about $0.30)
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { handleInbound } from '../src/gateway/inbound.ts'
import { identities, users } from '../src/db/repo.ts'
import { agentTurn } from '../src/agent/turn.ts'
import { decide } from '../src/agent/claude.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { blinkit } from '../tests/conversations/blinkit.ts'

const all = { blinkit }
const convo = all[(process.argv[2] ?? 'blinkit') as keyof typeof all]
const wa = new FakeChannel('whatsapp')
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
await wipe()
const phone = '+12025550140'
const u = await users.create(phone, { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'convo1@mail.impulse.you' })
await users.update(u.id, { name: 'Sam' })
await identities.upsert(u.id, 'whatsapp', phone)
// Past the introduction: this checks an ordinary conversation.
await q(`INSERT INTO messages (id, user_id, channel, direction, kind, body, meta, created_at) VALUES (gen_random_uuid(), $1, 'whatsapp', 'out', 'text', 'Hi Sam, I''m Impulse. What would you like to hand off first?', '{"origin":"reply"}', now() - interval '6 minutes')`, [u.id])

const words = (s: string) => s.split(/\s+/).filter(Boolean).length
const history: string[] = []
const times: number[] = []
let failed = 0
let usd = 0
let n = 0
for (const turn of convo.turns) {
  await handleInbound({ id: `c${++n}`, channel: 'whatsapp', from: phone, threadId: phone, at: new Date(), kind: 'text', text: turn.say }, { channel: () => wa })
  const t0 = Date.now()
  usd += (await agentTurn(u.id)).usd
  const secs = (Date.now() - t0) / 1000
  times.push(secs)
  const out = wa.sent.splice(0).filter((s) => s.message.kind === 'text').map((s) => (s.message as { text: string }).text)
  // A message that is only a link is the source for a looked-up fact: it doesn't count as words.
  const links = out.filter((t) => /^https?:\/\/\S+$/.test(t.trim()))
  // So is a link on its own line at the end of the answer.
  const reply = out.filter((t) => !links.includes(t)).join('\n\n').replace(/\n+\s*(https?:\/\/\S+)\s*$/, (_, l: string) => (links.push(l), ''))
  const problems: string[] = []
  if (!out.length) problems.push('no reply')
  if (out.length > turn.maxMessages) problems.push(`${out.length} messages (max ${turn.maxMessages})`)
  if (words(reply) > turn.maxWords) problems.push(`${words(reply)} words (max ${turn.maxWords})`)
  if (/[—;]|\*\*|^#/m.test(reply.replace(/https?:\/\/\S+/g, ''))) problems.push('em dash, semicolon or markdown')
  if (out.length) {
    const v = await decide<{ pass: boolean; why: string }>({
      purpose: 'conversation-check',
      system: 'You grade one reply from a personal assistant that people text. Pass only if ALL hold: (1) it answers the question that was asked, starting with the answer; (2) it contains what the expectation says and nothing the expectation rules out; (3) it does not repeat a question or request the assistant already made earlier in the conversation; (4) it reads like a person texting: plain, no headings or bold, no filler. Judge the substance: the expectation lists what must be there; extra accurate detail in a short reply is fine, and wording is free (\"Mostly, yes\" or \"Not forever\" is a direct answer). why: one short sentence naming the first thing wrong, or "ok".',
      input: `Conversation so far:\n${history.join('\n') || '(start)'}\n\nThey said: ${turn.say}\n\nAssistant replied:\n${reply}\n\nExpectation: ${turn.expect}`,
      schema: { type: 'object', properties: { pass: { type: 'boolean' }, why: { type: 'string' } }, required: ['pass', 'why'], additionalProperties: false },
    })
    if (!v.pass) problems.push(v.why)
  }
  history.push(`Them: ${turn.say}`, `Assistant: ${reply}`)
  if (problems.length) failed++
  console.log(`\n${problems.length ? '✖' : '✔'} ${turn.say}\n  ${reply.replace(/\n/g, '\n  ')}${links.length ? `\n  + link: ${links.join(' ')}` : ''}\n  [${words(reply)} words${problems.length ? `; ${problems.join('; ')}` : ''}]`)
}
const sorted = [...times].sort((a, b) => a - b)
console.log(`\n${convo.turns.length - failed}/${convo.turns.length} turns pass ($${usd.toFixed(2)}); reply time median ${sorted[Math.floor(sorted.length / 2)]!.toFixed(1)}s, slowest ${sorted[sorted.length - 1]!.toFixed(1)}s`)
await closeDb()
process.exit(failed ? 1 : 0)

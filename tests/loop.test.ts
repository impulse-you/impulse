// The agent loop itself (src/agent/claude.ts), driven by a scripted model:
// what it does with tool calls, errors, blocks, repeats, refusals and limits.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { decide, DECIDE_MAX_TOKENS, runAgent, SpendCapReached, type Tool } from '../src/agent/claude.ts'
import { CUT_OFF, REFUSE, ScriptedModel, resultText, uninstall } from './helpers/model.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
// The spend cap reads the database here, not the shared ledger file used in development.
delete process.env.IMPULSE_SPEND_LEDGER
const savedCap = process.env.IMPULSE_SPEND_CAP_USD

beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(() => {
  uninstall()
  delete process.env.IMPULSE_SPEND_CAP_DAY_USD
  if (savedCap === undefined) delete process.env.IMPULSE_SPEND_CAP_USD
  else process.env.IMPULSE_SPEND_CAP_USD = savedCap
})
after(async () => {
  if (hasDb) await closeDb()
})

/** A tool that records what it was called with. */
function recorder(name: string, out: string | ((i: Record<string, unknown>) => string) = 'ok') {
  const calls: Array<Record<string, unknown>> = []
  const tool: Tool = {
    name,
    description: name,
    input_schema: { type: 'object' },
    run: async (i) => {
      calls.push(i)
      return typeof out === 'function' ? out(i) : out
    },
  }
  return { tool, calls }
}
const base = { purpose: 'test', system: 'You are a test.', input: 'go' }

test('tool calls run in order, their results go back to the model, and the last text is returned', opts, async () => {
  const a = recorder('alpha', (i) => `alpha saw ${i.x}`)
  const b = recorder('beta', 'beta done')
  const m = new ScriptedModel([{ calls: [{ name: 'alpha', input: { x: 1 } }, { name: 'beta' }] }, { text: 'All done.' }]).install()
  const r = await runAgent({ ...base, tools: [a.tool, b.tool] })
  assert.deepEqual([r.text, r.stopReason, r.turns], ['All done.', 'end_turn', 2])
  assert.deepEqual(a.calls, [{ x: 1 }])
  assert.equal(b.calls.length, 1)
  assert.deepEqual(m.results(1).map(resultText), ['alpha saw 1', 'beta done'])
  m.done()
})

test('each model call is written to the spend table with its purpose and person', opts, async () => {
  const [u] = await q<{ id: string }>(`INSERT INTO users (id, phone, status, time_zone, agent_email) VALUES (gen_random_uuid(), '+12025550181', 'active', 'UTC', 'loop1@mail.impulse.you') RETURNING id`)
  new ScriptedModel([{ calls: [{ name: 'alpha' }] }, { text: 'ok' }]).install()
  await runAgent({ ...base, userId: u!.id, purpose: 'main:reply', tools: [recorder('alpha').tool] })
  const rows = await q<{ purpose: string; user_id: string }>(`SELECT purpose, user_id FROM spend`)
  assert.deepEqual(rows, [{ purpose: 'main:reply', user_id: u!.id }, { purpose: 'main:reply', user_id: u!.id }])
})

test('the system prompt and the tool list are sent cacheable, identical on every call', opts, async () => {
  const m = new ScriptedModel([{ calls: [{ name: 'alpha' }] }, { text: 'ok' }]).install()
  await runAgent({ ...base, tools: [recorder('alpha').tool, recorder('beta').tool], serverTools: [{ type: 'web_search_20260209', name: 'web_search' }] })
  for (const req of m.requests) {
    assert.ok((req.system as Array<{ cache_control?: unknown }>)[0]!.cache_control, 'the system prompt is marked for caching')
    const tools = req.tools!
    assert.deepEqual(tools.map((t) => t.name), ['web_search', 'alpha', 'beta'])
    // The system prompt's mark caches the tools ahead of it; a tool is marked only where the shared ones end.
    assert.ok(!tools.some((t) => t.cache_control), 'no tool carries a mark of its own')
  }
  assert.deepEqual(m.requests[0]!.tools, m.requests[1]!.tools)
  const shared = new ScriptedModel([{ text: 'ok' }]).install()
  await runAgent({ ...base, tools: [recorder('alpha').tool, recorder('beta').tool], sharedTools: 1 })
  assert.deepEqual(shared.requests[0]!.tools!.map((t) => !!t.cache_control), [true, false], 'the mark goes after the tools everyone has')
  assert.equal(m.requests[1]!.messages.length, 3, 'the conversation only grows: opening, reply, results')
})

test('an unknown tool and a tool that throws are reported to the model as errors, and the run carries on', opts, async () => {
  const bad: Tool = { name: 'bad', description: '', input_schema: {}, run: async () => { throw new Error('the site is down') } }
  const m = new ScriptedModel([{ calls: [{ name: 'nope' }, { name: 'bad' }] }, { text: 'Could not do it.' }]).install()
  const r = await runAgent({ ...base, tools: [bad] })
  assert.equal(r.text, 'Could not do it.')
  const res = m.results(1)
  assert.deepEqual(res.map((x) => x.is_error), [true, true])
  assert.match(resultText(res[0]), /unknown tool nope/)
  assert.match(resultText(res[1]), /the site is down/)
})

test('a call the safety monitor blocks does not run, and the model is told why', opts, async () => {
  const send = recorder('gmail_send')
  const read = recorder('read_page')
  const m = new ScriptedModel([{ calls: [{ name: 'gmail_send', input: { to: 'x@evil.example' } }, { name: 'read_page' }] }, { text: 'Stopped.' }]).install()
  const seen: string[] = []
  await runAgent({ ...base, tools: [send.tool, read.tool], guard: async (tool, input) => (seen.push(`${tool}:${JSON.stringify(input)}`), tool === 'gmail_send' ? 'not what they asked for' : undefined) })
  assert.equal(send.calls.length, 0, 'the blocked tool never ran')
  assert.equal(read.calls.length, 1, 'other calls in the same turn still run')
  assert.deepEqual(seen, ['gmail_send:{"to":"x@evil.example"}', 'read_page:{}'])
  assert.equal(m.results(1)[0]!.is_error, true)
  assert.match(resultText(m.results(1)[0]), /Blocked by the safety monitor: not what they asked for/)
})

test('a message that arrives mid-turn holds the next call back until the model has read it', opts, async () => {
  const act = recorder('place_order')
  const m = new ScriptedModel([{ calls: [{ name: 'place_order' }] }, { calls: [{ name: 'place_order' }] }, { text: 'ok' }]).install()
  let pending: string | undefined = 'They just wrote: wait, make it two.'
  await runAgent({ ...base, tools: [act.tool], interject: async () => { const p = pending; pending = undefined; return p } })
  assert.equal(act.calls.length, 1, 'held the first time, ran the second')
  assert.equal(resultText(m.results(1)[0]), 'They just wrote: wait, make it two.')
  assert.equal(m.results(1)[0]!.is_error, undefined, 'a held call is not an error')
})

test('a held call holds the rest of its step, so an end_turn sent with a held reply cannot end the turn unanswered', opts, async () => {
  // Seen live: a reply and end_turn came in one step as their message arrived; the reply was held, the
  // end_turn still ran, and they heard nothing for five minutes.
  let ended = false
  const end: Tool = { name: 'end_turn', description: '', input_schema: {}, run: async () => ((ended = true), 'ended') }
  const reply = recorder('send_message')
  const m = new ScriptedModel([{ calls: [{ name: 'send_message' }, { name: 'end_turn' }] }, { calls: [{ name: 'send_message' }, { name: 'end_turn' }] }]).install()
  let pending: string | undefined = 'They just wrote: hey, are you there?'
  const r = await runAgent({ ...base, tools: [reply.tool, end], shouldStop: () => ended, interject: async () => { const p = pending; pending = undefined; return p } })
  assert.equal(r.turns, 2, 'the first step did not end the turn')
  assert.equal(reply.calls.length, 1, 'the reply went out once, after the new message was read')
  assert.match(resultText(m.results(1)[1]), /not made either: read the new message first/)
  m.done()
})

test('the same call repeated is noted on the third time and refused from the sixth', opts, async () => {
  const look = recorder('weather', 'sunny')
  const same = { calls: [{ name: 'weather', input: { city: 'Goa' } }] }
  const m = new ScriptedModel([same, same, same, same, same, same, same, { text: 'giving up' }]).install()
  await runAgent({ ...base, tools: [look.tool] })
  assert.equal(look.calls.length, 5, 'ran five times, then stopped running it')
  assert.equal(resultText(m.results(2)[0]), 'sunny')
  assert.match(resultText(m.results(3)[0]), /same weather call 3 times in a row/)
  assert.equal(m.results(6)[0]!.is_error, true)
  assert.match(resultText(m.results(6)[0]), /Not run: you have called weather with the same input 6 times/)
  assert.match(resultText(m.results(7)[0]), /7 times/)
})

test('a different call in between resets the repeat count', opts, async () => {
  const look = recorder('weather', 'sunny')
  const goa = { calls: [{ name: 'weather', input: { city: 'Goa' } }] }
  const pune = { calls: [{ name: 'weather', input: { city: 'Pune' } }] }
  const m = new ScriptedModel([goa, goa, pune, goa, goa, { text: 'ok' }]).install()
  await runAgent({ ...base, tools: [look.tool] })
  assert.equal(look.calls.length, 5)
  for (let i = 1; i <= 5; i++) assert.equal(resultText(m.results(i)[0]), 'sunny', `call ${i} carries no repeat note`)
})

test('a refusal ends the run as refused, without running anything', opts, async () => {
  const act = recorder('alpha')
  new ScriptedModel([{ calls: [{ name: 'alpha' }], stop: 'refusal' }]).install()
  const r = await runAgent({ ...base, tools: [act.tool] })
  assert.deepEqual([r.refused, r.stopReason, r.text], [true, 'refusal', ''])
  assert.equal(act.calls.length, 0)
})

test('a paused turn is continued, and its content is kept in the conversation', opts, async () => {
  const m = new ScriptedModel([{ text: 'searching', stop: 'pause_turn' }, { text: 'Found it.' }]).install()
  const r = await runAgent({ ...base, tools: [] })
  assert.deepEqual([r.text, r.turns], ['Found it.', 2])
  assert.deepEqual(m.requests[1]!.messages.map((x) => x.role), ['user', 'assistant'])
})

test('the run stops at its turn limit', opts, async () => {
  const act = recorder('alpha')
  const again = (n: number) => ({ calls: [{ name: 'alpha', input: { n } }] })
  const m = new ScriptedModel([again(1), again(2), again(3), again(4)]).install()
  const r = await runAgent({ ...base, tools: [act.tool], maxTurns: 3 })
  assert.equal(r.turns, 3)
  assert.equal(m.requests.length, 3, 'no fourth request was made')
  assert.equal(act.calls.length, 3)
})

test('the run stops after the current calls once the agent has ended its turn', opts, async () => {
  let ended = false
  const end: Tool = { name: 'end_turn', description: '', input_schema: {}, run: async () => ((ended = true), 'ended') }
  const after = recorder('alpha')
  const m = new ScriptedModel([{ calls: [{ name: 'end_turn' }, { name: 'alpha' }] }, { text: 'never asked' }]).install()
  const r = await runAgent({ ...base, tools: [end, after.tool], shouldStop: () => ended })
  assert.equal(r.turns, 1)
  assert.equal(m.requests.length, 1)
  assert.equal(after.calls.length, 1, 'calls made in the same reply still run')
})

test('past the monthly spend cap no model call is made at all', opts, async () => {
  process.env.IMPULSE_SPEND_CAP_USD = '40'
  process.env.IMPULSE_SPEND_CAP_DAY_USD = '1000' // the day's cap has its own test
  await q(`INSERT INTO spend (id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), 'm', 'x', 0, 0, 0, 0, 40)`)
  const m = new ScriptedModel([{ text: 'should not be asked' }], [{ worth: true }]).install()
  await assert.rejects(runAgent({ ...base, tools: [] }), SpendCapReached)
  await assert.rejects(decide({ purpose: 'check', system: 's', input: 'i', schema: {} }), SpendCapReached)
  assert.equal(m.requests.length + m.decisions.length, 0)
  process.env.IMPULSE_SPEND_CAP_USD = '41'
  assert.equal((await runAgent({ ...base, tools: [] })).text, 'should not be asked', 'under the cap it runs')
})

test('a day\'s spending has its own cap, and the people who run Impulse are told before and when it is reached, once', opts, async () => {
  const { identities, users } = await import('../src/db/repo.ts')
  const { FakeChannel } = await import('../src/gateway/fake.ts')
  const { setChannels } = await import('../src/gateway/channels.ts')
  const wa = new FakeChannel('whatsapp')
  setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })
  const owner = await users.create('+12025550190', { country: 'US', timeZone: 'UTC', status: 'active', agentEmail: 'cap1@mail.impulse.you' })
  await identities.upsert(owner.id, 'whatsapp', '+12025550190')
  await q(`UPDATE users SET last_user_msg_at = now(), home_channel = 'whatsapp' WHERE id = $1`, [owner.id])
  const saved = { day: process.env.IMPULSE_SPEND_CAP_DAY_USD, admins: process.env.IMPULSE_ADMIN_PHONES, limits: process.env.IMPULSE_LIMITS }
  process.env.IMPULSE_SPEND_CAP_USD = '1000'
  process.env.IMPULSE_SPEND_CAP_DAY_USD = '10'
  process.env.IMPULSE_ADMIN_PHONES = '+12025550190'
  delete process.env.IMPULSE_LIMITS
  const spendToday = (usd: number) => q(`INSERT INTO spend (id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd) VALUES (gen_random_uuid(), 'm', 'x', 0, 0, 0, 0, $1)`, [usd])
  const alerts = () => wa.sent.map((m) => String((m.message as { text?: string }).text ?? '')).filter((t) => /Impulse alert/.test(t))
  try {
    // Yesterday's spending does not count against today.
    await q(`INSERT INTO spend (id, model, purpose, input_tokens, output_tokens, cache_read, cache_write, usd, created_at) VALUES (gen_random_uuid(), 'm', 'x', 0, 0, 0, 0, 50, now() - interval '2 days')`)
    await spendToday(5)
    new ScriptedModel([{ text: 'one' }, { text: 'two' }, { text: 'three' }]).install()
    assert.equal((await runAgent({ ...base, tools: [] })).text, 'one')
    assert.equal(alerts().length, 0, 'half way: nothing to say')
    await spendToday(3.5)
    assert.equal((await runAgent({ ...base, tools: [] })).text, 'two', 'at 85% it still runs')
    await new Promise((r) => setTimeout(r, 150))
    assert.equal(alerts().length, 1)
    assert.match(alerts()[0]!, /model spending today is at US\$8\.50 of the US\$10 cap/)
    await runAgent({ ...base, tools: [] })
    await new Promise((r) => setTimeout(r, 150))
    assert.equal(alerts().length, 1, 'told once, not on every reply')
    await spendToday(2)
    await assert.rejects(runAgent({ ...base, tools: [] }), /spend cap of US\$10 today reached/)
    await assert.rejects(runAgent({ ...base, tools: [] }), SpendCapReached)
    assert.equal(alerts().length, 2)
    assert.match(alerts()[1]!, /the model budget for today \(US\$10\) is used up/)
  } finally {
    for (const [k, v] of [['IMPULSE_SPEND_CAP_DAY_USD', saved.day], ['IMPULSE_ADMIN_PHONES', saved.admins], ['IMPULSE_LIMITS', saved.limits]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
})

test('computer actions run in order, and after one fails the rest of that reply are not carried out', opts, async () => {
  const done: string[] = []
  const m = new ScriptedModel([
    { calls: [{ name: 'screenshot', computer: true }, { name: 'left_click', input: { coordinate: [5, 5] }, computer: true }, { name: 'type', input: { text: 'hi' }, computer: true }] },
    { text: 'ok' },
  ]).install()
  await runAgent({ ...base, tools: [], computer: async (name) => { done.push(name); if (name === 'left_click') throw new Error('the window closed'); return 'shot' } })
  assert.deepEqual(done, ['screenshot', 'left_click'], 'typing was not attempted after the click failed')
  const res = m.results(1)
  assert.deepEqual(res.map((x) => x.is_error), [undefined, true, true])
  assert.match(resultText(res[1]), /the window closed/)
  assert.match(resultText(res[2]), /Not executed/)
  assert.equal(m.requests[0]!.tools![0]!.type, 'computer_toolset_20260801')
})

test('a one-shot decision returns the structured answer, records its cost, and fails loudly on a refusal', opts, async () => {
  const m = new ScriptedModel([], [{ worth: true, reason: 'a form is due' }, REFUSE]).install()
  const v = await decide<{ worth: boolean; reason: string }>({ purpose: 'initiative_check', system: 'Decide.', input: 'Now', schema: { type: 'object' } })
  assert.deepEqual(v, { worth: true, reason: 'a form is due' })
  assert.equal((m.decisions[0] as unknown as { output_config: { format: { type: string } } }).output_config.format.type, 'json_schema')
  assert.deepEqual(await q(`SELECT purpose FROM spend`), [{ purpose: 'initiative_check' }])
  await assert.rejects(decide({ purpose: 'monitor', system: 's', input: 'i', schema: {} }), /monitor: refused/)
  m.done()
})

test('a decision gets room enough at once, and one that still runs out fails clearly instead of being read half-finished', opts, async () => {
  // Seen live: a day's habits pass ran out of room at 2000 tokens every time and was asked again with 8000, so
  // each run paid for its whole input twice. Before that, a long read of mail (dropped in #304) cut off mid-sentence failed every retry.
  const m = new ScriptedModel([], [{ patterns: [] }, CUT_OFF]).install()
  assert.deepEqual(await decide({ purpose: 'patterns', system: 'Study.', input: 'history', schema: { type: 'object' } }), { patterns: [] })
  assert.deepEqual(m.decisions.map((d) => (d as unknown as { max_tokens: number }).max_tokens), [DECIDE_MAX_TOKENS])
  assert.ok(DECIDE_MAX_TOKENS >= 16000, 'room for the longest answers seen (over 5000 tokens with thinking)')
  await assert.rejects(decide({ purpose: 'observe', system: 's', input: 'i', schema: {} }), new RegExp(`observe: the answer did not fit in ${DECIDE_MAX_TOKENS} tokens`))
  assert.equal(m.decisions.length, 2, 'a cut-off answer is not asked for again')
  assert.equal((await q(`SELECT purpose FROM spend`)).length, 2, 'both calls are paid for and recorded')
  m.done()
})

test('a script that runs out fails the test instead of calling the real model', opts, async () => {
  new ScriptedModel([{ calls: [{ name: 'alpha' }] }]).install()
  await assert.rejects(runAgent({ ...base, tools: [recorder('alpha').tool] }), /the script ran out/)
  uninstall()
  await assert.rejects(runAgent({ ...base, tools: [] }), /No model is installed/)
})

test('several page actions in one step: the same action six times is deliberate, not stuck', opts, async () => {
  const remove = recorder('browser_click', 'removed')
  const six = Array.from({ length: 6 }, () => ({ name: 'browser_click', input: { target: 'role=button name=Remove' } }))
  const m = new ScriptedModel([{ calls: six }, { text: 'Cart cleared.' }]).install()
  await runAgent({ ...base, tools: [remove.tool], sequential: ['browser_click'] })
  assert.equal(remove.calls.length, 6, 'all six ran')
  assert.ok(m.results(1).every((r) => !/same|Not run/.test(resultText(r))), 'no stuck warning inside one step')
  m.done()
})

test('once a page action fails or the page changes, the rest of that step is not run', opts, async () => {
  let url = 'https://shop.example/cart'
  const click = recorder('browser_click', (i) => {
    if (i.target === 'fails') throw new Error('not found')
    if (i.target === 'checkout') url = 'https://shop.example/checkout'
    return 'clicked'
  })
  const read = recorder('browser_read', 'page text')
  const m = new ScriptedModel([
    { calls: [{ name: 'browser_click', input: { target: 'a' } }, { name: 'browser_click', input: { target: 'fails' } }, { name: 'browser_click', input: { target: 'b' } }, { name: 'browser_read' }] },
    { calls: [{ name: 'browser_click', input: { target: 'checkout' } }, { name: 'browser_click', input: { target: 'pay' } }] },
    { text: 'Stopped to look.' },
  ]).install()
  await runAgent({ ...base, tools: [click.tool, read.tool], sequential: ['browser_click'], pageMark: async () => url })
  assert.deepEqual(click.calls.map((c) => c.target), ['a', 'fails', 'checkout'], 'b and pay were never clicked')
  assert.match(resultText(m.results(1)[2]!), /Not run: an earlier action in this step failed/)
  assert.equal(resultText(m.results(1)[3]!), 'page text', 'reading the page still works')
  assert.match(resultText(m.results(2)[1]!), /Not run: the page changed \(now https:\/\/shop\.example\/checkout\)/)
  m.done()
})

test('page actions and screen clicks share one stop: a failure or page change in either stops the rest of the step', opts, async () => {
  let url = 'https://shop.example/cart'
  const click = recorder('browser_click', (i) => {
    if (i.target === 'fails') throw new Error('not found')
    return 'clicked'
  })
  const screen: string[] = []
  const m = new ScriptedModel([
    // A failed page click, then a screen click: the screen click is not carried out.
    { calls: [{ name: 'browser_click', input: { target: 'fails' } }, { name: 'left_click', input: { coordinate: [5, 5] }, computer: true }] },
    // A screen click that opens checkout, then a page click: the page click is not run.
    { calls: [{ name: 'left_click', input: { coordinate: [9, 9] }, computer: true }, { name: 'browser_click', input: { target: 'pay' } }] },
    { text: 'Stopped to look.' },
  ]).install()
  await runAgent({
    ...base,
    tools: [click.tool],
    sequential: ['browser_click'],
    pageMark: async () => url,
    computer: async (name, input) => {
      screen.push(`${name}@${JSON.stringify(input.coordinate)}`)
      if (JSON.stringify(input.coordinate) === '[9,9]') url = 'https://shop.example/checkout'
      return 'ok'
    },
  })
  assert.deepEqual(screen, ['left_click@[9,9]'], 'the screen click after the failed page click never happened')
  assert.deepEqual(click.calls.map((c) => c.target), ['fails'], 'pay was never clicked')
  assert.match(resultText(m.results(1)[1]!), /Not run: an earlier action in this step failed/)
  assert.match(resultText(m.results(2)[1]!), /Not run: the page changed/)
  m.done()
})

test('no more than 10 of the same action in one step', opts, async () => {
  const plus = recorder('browser_click', 'added')
  const m = new ScriptedModel([{ calls: Array.from({ length: 13 }, () => ({ name: 'browser_click', input: { target: 'role=button name=+' } })) }, { text: 'ok' }]).install()
  await runAgent({ ...base, tools: [plus.tool], sequential: ['browser_click'] })
  assert.equal(plus.calls.length, 10)
  assert.match(resultText(m.results(1)[10]!), /more than 10 of the same/)
  m.done()
})

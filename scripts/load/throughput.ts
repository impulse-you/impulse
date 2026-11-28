// How many conversations one copy of Impulse carries. Runs the real inbound path, job queue, agent loop, tools
// and outbox in one process (one copy), against the load database, with a stand-in for Claude that answers
// after a realistic delay (each model call LOAD_MODEL_MS, default 2500 ms; a turn is two calls: reply, then end)
// and fake channels. Messages arrive at LOAD_RATE a second for LOAD_SECONDS; it reports how many replies went
// out, how long people waited, and the copy's memory and CPU. Never point it at production.
// Usage: LOAD_DATABASE_URL=<.../impulse_load> LOAD_RATE=5 LOAD_SECONDS=60 IMPULSE_WORKERS=16 node --env-file=.env scripts/load/throughput.ts
import { performance } from 'node:perf_hooks'
const url = process.env.LOAD_DATABASE_URL
if (!url || !/impulse_load/.test(url)) throw new Error('set LOAD_DATABASE_URL to the impulse_load database')
process.env.DATABASE_URL = url
process.env.IMPULSE_TYPING_DELAY = '0'
process.env.IMPULSE_DEBOUNCE_MS = '0'
process.env.IMPULSE_LIMITS = '0'
process.env.IMPULSE_INITIATIVE = '0'
process.env.IMPULSE_AUTOSCALE = '0'
const rate = Number(process.env.LOAD_RATE ?? 5)
const seconds = Number(process.env.LOAD_SECONDS ?? 60)
const modelMs = Number(process.env.LOAD_MODEL_MS ?? 2500)
const workers = Number(process.env.IMPULSE_WORKERS ?? 16)

const { q, closeDb } = await import('../../src/db/pool.ts')
const { setModelClient } = await import('../../src/agent/claude.ts')
const { setChannels } = await import('../../src/gateway/channels.ts')
const { FakeChannel } = await import('../../src/gateway/fake.ts')
const { handleInbound } = await import('../../src/gateway/inbound.ts')
const { workLoop, stopWorker } = await import('../../src/worker.ts')
await import('../../src/routes.ts')

// Only what this run creates is measured: nothing left waiting from earlier runs.
await q(`UPDATE jobs SET done_at = now() WHERE done_at IS NULL`)
await q(`UPDATE events SET consumed_at = now() WHERE consumed_at IS NULL`)
await q(`UPDATE tasks SET status = 'done' WHERE status IN ('waiting_on_user', 'running')`)
await q(`UPDATE open_loops SET closed_at = now(), outcome = 'load' WHERE closed_at IS NULL`)
await q(`DELETE FROM replicas`)

const wa = new FakeChannel('whatsapp')
const sentAt = new Map<string, number>()
const send = wa.send.bind(wa)
wa.send = async (threadId, m) => {
  if (arrivedAt.has(threadId) && !sentAt.has(threadId)) sentAt.set(threadId, performance.now())
  return send(threadId, m)
}
setChannels({ get: (k) => (k === 'whatsapp' ? wa : undefined) })

const usage = { input_tokens: 2000, output_tokens: 60, cache_read_input_tokens: 15000, cache_creation_input_tokens: 0 }
const wait = () => new Promise((r) => setTimeout(r, modelMs * (0.7 + Math.random() * 0.6)))
let n = 0
setModelClient({
  beta: {
    messages: {
      create: async (p: { messages: Array<{ role: string; content: unknown }> }) => {
        await wait()
        const last = p.messages.at(-1)
        const afterTool = Array.isArray(last?.content) && (last!.content as Array<{ type: string }>).some((b) => b.type === 'tool_result')
        if (afterTool) return { id: `m${++n}`, role: 'assistant', content: [{ type: 'tool_use', id: `t${++n}`, name: 'end_turn', input: {} }], stop_reason: 'tool_use', usage }
        return { id: `m${++n}`, role: 'assistant', content: [{ type: 'tool_use', id: `t${++n}`, name: 'send_message', input: { text: 'On it. I will order that now and tell you the total first.' } }], stop_reason: 'tool_use', usage }
      },
    },
  },
  messages: { create: async () => (await wait(), { content: [{ type: 'text', text: '{"worth":false,"reason":"load test","was":[],"waiting":false,"about":"","need":""}' }], stop_reason: 'end_turn', usage }) },
})

const arrivedAt = new Map<string, number>()
const loop = workLoop(workers)
const t0 = performance.now()
let cpu0 = process.cpuUsage()
let peakRss = 0
const sampler = setInterval(() => (peakRss = Math.max(peakRss, process.memoryUsage().rss)), 500)
let sentCount = 0
for (let s = 0; s < seconds; s++) {
  const tick = performance.now()
  for (let i = 0; i < rate; i++) {
    const g = 1 + Math.floor(Math.random() * 1_000_000)
    const phone = '+9' + String(g).padStart(11, '0')
    arrivedAt.set(phone, performance.now())
    void handleInbound({ id: `load-${s}-${i}-${g}`, channel: 'whatsapp', from: phone, threadId: phone, at: new Date(), kind: 'text', text: 'Can you order Balaji masala wafers from Blinkit for me' } as never, { channel: () => wa } as never).catch((e) => console.error('inbound', String(e).slice(0, 120)))
    sentCount++
  }
  await new Promise((r) => setTimeout(r, Math.max(0, 1000 - (performance.now() - tick))))
}
// Let the queue drain for up to two minutes.
for (let i = 0; i < 120 && sentAt.size < arrivedAt.size; i++) await new Promise((r) => setTimeout(r, 1000))
const elapsed = (performance.now() - t0) / 1000
const cpu = process.cpuUsage(cpu0)
clearInterval(sampler)
stopWorker()
await loop
const waits = [...arrivedAt].filter(([p]) => sentAt.has(p)).map(([p, t]) => (sentAt.get(p)! - t) / 1000).sort((a, b) => a - b)
const pct = (x: number) => waits[Math.min(waits.length - 1, Math.floor(waits.length * x))]?.toFixed(1)
console.log(JSON.stringify({
  workers, rate_per_s: rate, seconds, model_call_ms: modelMs,
  messages_in: sentCount, replies_out: sentAt.size, unanswered: arrivedAt.size - sentAt.size,
  reply_wait_s: { p50: pct(0.5), p95: pct(0.95), max: waits.at(-1)?.toFixed(1) },
  replies_per_s: +(sentAt.size / elapsed).toFixed(2),
  cpu_percent_of_one_core: +(((cpu.user + cpu.system) / 1000 / (elapsed * 1000)) * 100).toFixed(0),
  peak_memory_mb: Math.round(peakRss / 1e6),
}))
await closeDb()
process.exit(0)

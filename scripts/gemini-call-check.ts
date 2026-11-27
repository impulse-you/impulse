// Live check of a call on Gemini Live, without a phone: a caller's voice (Google speech, Indian English,
// 8 kHz μ-law as the phone sends it) is played in; what Impulse says comes back as phone audio and a
// transcript, and a question it cannot answer from its instructions goes through its lookup tool.
// Usage: node --env-file=.env scripts/gemini-call-check.ts   (a few cents)
import { writeFileSync } from 'node:fs'
import { accessToken } from '../src/gcp.ts'
import { startGemini } from '../src/voice/gemini.ts'
import type { CallPlan } from '../src/voice/calls.ts'

async function say(text: string): Promise<Buffer> {
  const r = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
    method: 'POST',
    headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ input: { text }, voice: { languageCode: 'en-IN', name: 'en-IN-Chirp3-HD-Charon' }, audioConfig: { audioEncoding: 'MULAW', sampleRateHertz: 8000 } }),
  })
  const d = (await r.json()) as { audioContent?: string }
  // The response is a WAV file: skip its header to get the raw μ-law samples.
  const wav = Buffer.from(d.audioContent!, 'base64')
  const at = wav.indexOf('data')
  return wav.subarray(at + 8)
}
const silence = (ms: number) => Buffer.alloc(ms * 8, 0xff)

const looked: string[] = []
let transcript: string[] = []
const plan: CallPlan = {
  instructions: "You are Impulse, Vivek's personal assistant, on a phone call with him. Talk like a good human assistant on the phone: short and warm. When you speak English, speak it with an Indian accent. For anything about his plans, use lookup.",
  tools: [{ type: 'function', name: 'lookup', description: 'Ask Impulse a question about his plans and get a short answer to say.', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } }],
  async run(name, args) { looked.push(`${name}(${JSON.stringify(args)})`); return 'His flight to Mumbai leaves at 7:40 tomorrow morning from Terminal 1. Web check-in is open.' },
  async finish(t) { transcript = t },
  greet: true,
  language: 'en-IN',
}
const out: Buffer[] = []
let firstSound = 0
const t0 = Date.now()
const g = startGemini(plan, { audio: (p) => { if (!firstSound) firstSound = Date.now() - t0; out.push(Buffer.from(p, 'base64')) }, barge: () => {}, end: () => {} })
if (!(await g.started)) { console.log('FAIL: Gemini did not start'); process.exit(1) }
const feed = async (audio: Buffer) => { for (let i = 0; i < audio.length; i += 160) { g.feed(audio.subarray(i, i + 160).toString('base64')); await new Promise((r) => setTimeout(r, 20)) } }
await feed(silence(6000))
await feed(await say('Hi. When is my flight tomorrow?'))
await feed(silence(9000))
g.close()
await g.done
const ulaw = Buffer.concat(out)
const h = Buffer.alloc(46); h.write('RIFF', 0); h.writeUInt32LE(38 + ulaw.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(18, 16); h.writeUInt16LE(7, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(8000, 24); h.writeUInt32LE(8000, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.writeUInt16LE(0, 36); h.write('data', 38); h.writeUInt32LE(ulaw.length, 42)
const file = process.argv[2] ?? '/tmp/gemini-call.wav'
writeFileSync(file, Buffer.concat([h, ulaw]))
console.log(`first sound after ${firstSound} ms; ${(ulaw.length / 8000).toFixed(1)} s of speech; tools: ${looked.join(', ') || 'none'}`)
console.log(transcript.join('\n'))
const ok = firstSound > 0 && looked.length > 0 && transcript.some((l) => l.startsWith('Them:')) && transcript.some((l) => /7:40|seven forty/i.test(l))
console.log(ok ? 'PASS' : 'FAIL', '→', file)
process.exit(ok ? 0 : 1)

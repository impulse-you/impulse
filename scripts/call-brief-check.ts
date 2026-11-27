// Live check, without a phone, that the voice on a call uses what it is told about the person: a caller
// (synthetic, Indian English) asks what Impulse knows and about an earlier chat. Runs on Gemini Live.
// Usage: node --env-file=.env scripts/call-brief-check.ts   (a few cents)
import { accessToken } from '../src/gcp.ts'
import { startGemini } from '../src/voice/gemini.ts'
import { KNOWN_INTRO, type CallPlan } from '../src/voice/calls.ts'

async function say(text: string): Promise<Buffer> {
  const r = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
    method: 'POST',
    headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ input: { text }, voice: { languageCode: 'en-IN', name: 'en-IN-Chirp3-HD-Kore' }, audioConfig: { audioEncoding: 'MULAW', sampleRateHertz: 8000 } }),
  })
  const wav = Buffer.from(((await r.json()) as { audioContent: string }).audioContent, 'base64')
  return wav.subarray(wav.indexOf('data') + 8)
}
const silence = (ms: number) => Buffer.alloc(ms * 8, 0xff)
const brief = `Who they are: Sam Rao, sam@example.com; country IN; it is 28 Nov, 13:10 where they are (Asia/Kolkata).

What you remember about them:
- Lives in Ahmedabad
- Asked about a white iPhone 12

Your recent chat with them, oldest first (you are "You"):
[27 Nov, 21:40] Them: Order Balaji masala wafers from Blinkit
[27 Nov, 21:41] You: Sure. Can I log in to Blinkit with your number? I'll ask you for the code.
[27 Nov, 22:15] Them: Order a 4-pack of Maggi Double Masala from Zepto
[27 Nov, 22:31] You: No luck. Zepto's login failed and never sent a code, so I couldn't order anything.

Tasks you are working on for them:
- Order Balaji masala wafers on Blinkit: waiting for them: their OK to log in to Blinkit

Tasks that ended recently:
- Order Maggi Double Masala on Zepto: did not work. Could not log in to Zepto.`
const looked: string[] = []
let transcript: string[] = []
const plan: CallPlan = {
  instructions: `You are Impulse, Sam's personal assistant, on a phone call with them. Talk the way a good human assistant does on the phone: short, warm, to the point.\n- For anything you don't know, use lookup.\n\n${KNOWN_INTRO}\n\n${brief}`,
  tools: [{ type: 'function', name: 'lookup', description: 'Ask Impulse (with their memory, tasks, calendar and email) a question and get a short answer to say.', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } }],
  async run(name, args) { looked.push(`${name}(${JSON.stringify(args)})`); return 'Nothing more on record.' },
  async finish(t) { transcript = t },
  greet: true,
  language: 'en-IN',
}
const g = startGemini(plan, { audio: () => {}, barge: () => {}, end: () => {} })
if (!(await g.started)) { console.log('FAIL: Gemini did not start'); process.exit(1) }
const feed = async (audio: Buffer) => { for (let i = 0; i < audio.length; i += 160) { g.feed(audio.subarray(i, i + 160).toString('base64')); await new Promise((r) => setTimeout(r, 20)) } }
await feed(silence(5000))
for (const line of ['What all data do you have about me so far?', 'Do you remember our chat about Blinkit? What was it about?', 'And what happened with the Zepto order?']) {
  await feed(await say(line))
  await feed(silence(11000))
}
g.close()
await g.done
console.log(transcript.join('\n'))
console.log('lookups:', looked.join(', ') || 'none')
const said = transcript.filter((l) => l.startsWith('Impulse:')).join(' ')
const ok = /wafers|Balaji/i.test(said) && /Ahmedabad|iPhone|sam@example|Blinkit/i.test(said) && /log ?in|code/i.test(said) && !/don't have (any|access)|no (personal )?data|do not have any/i.test(said)
console.log(ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)

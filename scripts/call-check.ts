// Live check of phone calls, with the real voice model and no phone line: the caller's side is played
// from synthesised speech through the same relay a real call uses, and what Impulse said back is read
// from the call's transcript.
//   in:        the person rings Impulse and asks for something  -> it is handed to their chat
//   ask:       the person asks whether Impulse will call them about a flight -> it says it can
//   concierge: Impulse rings a "hotel" that answers and offers a room -> it books and ends the call
// Usage: node --env-file=.env scripts/call-check.ts [in] [concierge]   (about 10 cents)
import '../tests/helpers/testdb.ts'
import { wipe } from '../tests/helpers/testdb.ts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { events, users } from '../src/db/repo.ts'
import { closeDb, orm, q } from '../src/db/pool.ts'
import { calls } from '../src/db/schema.ts'
import { relay, ringing } from '../src/voice/calls.ts'
import { speak } from '../src/voice/speech.ts'
import '../src/routes.ts'

const dir = mkdtempSync(join(tmpdir(), 'impulse-call-'))
/** Speech as the phone network carries it: 8 kHz mu-law, in 20 ms frames. */
async function phoneAudio(text: string): Promise<string[]> {
  writeFileSync(join(dir, 'in.opus'), await speak(text, undefined, 'ash'))
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', join(dir, 'in.opus'), '-ar', '8000', '-ac', '1', '-f', 'mulaw', join(dir, 'out.ulaw')])
  const raw = readFileSync(join(dir, 'out.ulaw'))
  const frames: string[] = []
  for (let i = 0; i < raw.length; i += 160) frames.push(raw.subarray(i, i + 160).toString('base64'))
  return frames
}
const SILENCE = Buffer.alloc(160, 0xff).toString('base64')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

class Phone {
  heard = 0
  cleared = 0
  closed = false
  private h: Record<string, Array<(d?: unknown) => void>> = {}
  on(e: string, f: (d?: unknown) => void) { (this.h[e] ??= []).push(f) }
  send(data: string) { const m = JSON.parse(data); if (m.event === 'media') this.heard += Buffer.from(m.media.payload, 'base64').length; if (m.event === 'clear') this.cleared++ }
  close() { if (this.closed) return; this.closed = true; for (const f of this.h.close ?? []) f() }
  put(m: unknown) { for (const f of this.h.message ?? []) f(JSON.stringify(m)) }
  /** Plays speech into the call at the speed it was spoken, then a second of quiet so the end is heard. */
  async speakInto(frames: string[]) {
    for (const payload of [...frames, ...Array(60).fill(SILENCE)]) { if (this.closed) return; this.put({ event: 'media', media: { payload } }); await wait(20) }
  }
  /** Waits until Impulse has stopped talking for a moment (or the call ended). */
  async untilQuiet(maxMs = 25_000) {
    let last = -1
    const until = Date.now() + maxMs
    while (Date.now() < until && !this.closed) { await wait(1200); if (this.heard === last && this.heard > 0) return; last = this.heard }
  }
}

const which = process.argv.slice(2).length ? process.argv.slice(2) : ['in', 'ask', 'concierge']
let failed = 0
const check = (ok: boolean, what: string) => { console.log(`  ${ok ? 'ok ' : 'FAIL'} ${what}`); if (!ok) failed++ }
for (const name of which) {
  await wipe()
  const u = await users.create('+12025550190', { country: 'US', timeZone: 'America/New_York', status: 'active', agentEmail: 'call1@mail.impulse.you' })
  await users.update(u.id, { name: 'Sam Rao' })
  const me = (await users.byId(u.id))!
  const phone = new Phone()
  let id: string
  if (name === 'in' || name === 'ask') id = await ringing(me, me.phone, true)
  else [{ id }] = (await orm().insert(calls).values({ userId: me.id, medium: 'pstn', direction: 'out', peer: '+14155550123', purpose: JSON.stringify({ purpose: 'Book a double room for the night of 5 December', details: 'One night, two people, up to $200. The booking is in the name Sam Rao. Pay at the hotel.', replyTo: null }), status: 'dialing' }).returning({ id: calls.id })) as [{ id: string }]
  console.log(`== ${name}`)
  const over = relay(phone)
  phone.put({ event: 'start', start: { streamSid: 'MZcheck', customParameters: { call: id } } })
  await wait(2500)
  if (name === 'ask') {
    // A question about Impulse itself: it must not deny what it can do, or invent an app.
    await phone.untilQuiet(8000)
    await phone.speakInto(await phoneAudio('If I have a flight and I forget about it, will you remind me by calling me?'))
    await phone.untilQuiet()
  } else   if (name === 'in') {
    await phone.untilQuiet(8000) // Impulse answers first
    const greeted = phone.heard
    await phone.speakInto(await phoneAudio('Hi. Please remind me to call my mother at five this evening.'))
    await phone.untilQuiet()
    check(greeted > 4000, `Impulse spoke first (${(greeted / 8000).toFixed(1)} s of speech before the caller said anything)`)
  } else {
    await phone.speakInto(await phoneAudio('Good afternoon, Hotel Sunrise, this is Priya. How can I help you?'))
    await phone.untilQuiet()
    await phone.speakInto(await phoneAudio('Yes, we have a double room on the fifth of December for one hundred and eighty dollars, pay at the hotel. I have booked it under Sam Rao. Your confirmation number is H S four four seven one. Anything else?'))
    await phone.untilQuiet()
    await phone.speakInto(await phoneAudio('You are welcome. Goodbye.'))
    await phone.untilQuiet(12_000)
  }
  if (!phone.closed) phone.put({ event: 'stop' })
  await over
  const [c] = await q<{ status: string; summary: string }>(`SELECT status, summary FROM calls WHERE id = $1`, [id])
  console.log(`  call record: ${c!.status}\n${(c!.summary ?? '').split('\n').map((l) => `    ${l}`).join('\n')}`)
  const evs = await events.take(me.id)
  check(phone.heard > 8000, `Impulse's voice came back down the line (${(phone.heard / 8000).toFixed(1)} s)`)
  check(/Them: /.test(c!.summary ?? '') && /Impulse: /.test(c!.summary ?? ''), 'both sides of the call were transcribed')
  if (name === 'ask') {
    const said = (c!.summary ?? '').split('\n').filter((l) => l.startsWith('Impulse:')).slice(1).join(' ')
    check(!/\b(can't|cannot|can not|don't|unable to)\b[^.]{0,40}\b(call|phone)/i.test(said), `it did not deny being able to call: ${said.slice(0, 220)}`)
    check(/\b(call|phone|ring)/i.test(said) && !/\bthe app\b/i.test(said), 'it said it can call, and did not mention an app')
  } else   if (name === 'in') {
    const req = evs.find((e) => e.kind === 'message')?.payload as { text?: string } | undefined
    check(!!req?.text && /mother|mom|mum/i.test(req.text) && /(5|five)/i.test(req.text), `the request reached their chat: ${req?.text ?? '(nothing)'}`)
  } else {
    const done = evs.find((e) => e.kind === 'task_done')?.payload as { result?: string } | undefined
    check(/AI assistant/i.test(c!.summary ?? ''), 'it said it was an AI assistant')
    check(!!done?.result && /180/.test(done.result), `the outcome came back as a finished task: ${done?.result ?? '(nothing)'}`)
    check(c!.status === 'done', 'the call was recorded as done')
  }
}
await closeDb()
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)

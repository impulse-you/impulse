// The parts of a call the web and the phone app share (shared/call.ts): the sound's conversion, which must match
// the server's own, base64 without the browser's helpers, the change of rate between a phone's microphone and the
// call's 8 kHz, the cut into 20 ms frames, and the socket's messages.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FRAME, NOT_YET, RATE, STOP_MESSAGE, callIsFor, decode, encode, framer, fromBase64, fromUlaw, mediaMessage, readMessage, resampler, socketFor, socketUrl, startMessage, toBase64, toUlaw } from '../shared/call.ts'
import { ulawToPcm } from '../src/voice/gemini.ts'
import * as web from '../web/src/lib/call.ts'

test("the sound matches the server's conversion both ways, byte for byte", () => {
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
  const pcm = Buffer.from(ulawToPcm(all.toString('base64')), 'base64')
  for (let i = 0; i < 256; i++) assert.equal(fromUlaw(i), pcm.readInt16LE(i * 2), `byte ${i}`)
  for (const v of [-32768, -12000, -300, -1, 0, 1, 300, 12000, 32767]) {
    const back = fromUlaw(toUlaw(v))
    assert.ok(Math.abs(back - v) <= Math.max(8, Math.abs(v) * 0.07), `${v} -> ${back}`)
  }
  const wave = Float32Array.from({ length: 160 }, (_, i) => Math.sin(i / 5) * 0.5)
  const round = decode(encode(wave))
  for (let i = 0; i < wave.length; i++) assert.ok(Math.abs(round[i]! - wave[i]!) < 0.03)
})

test('the web uses these very functions, not a copy', () => {
  for (const k of ['toUlaw', 'fromUlaw', 'encode', 'decode', 'toBase64', 'fromBase64', 'startMessage', 'mediaMessage', 'socketUrl'] as const) assert.equal(web[k], { toUlaw, fromUlaw, encode, decode, toBase64, fromBase64, startMessage, mediaMessage, socketUrl }[k], k)
  assert.match(web.WORKLET, /registerProcessor/)
})

test('base64 is written and read without the browser, for every length and byte', () => {
  for (const n of [0, 1, 2, 3, 4, 159, 160, 161]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff)
    const text = toBase64(bytes)
    assert.equal(text, Buffer.from(bytes).toString('base64'), `length ${n}`)
    assert.deepEqual([...fromBase64(text)], [...bytes])
  }
  assert.deepEqual([...fromBase64('AQID\nBA==')], [1, 2, 3, 4], 'a line break is skipped')
  assert.deepEqual([...fromBase64('é')], [])
})

test('a microphone at 16 or 48 kHz comes down to 8 kHz, whatever the size of the pieces', () => {
  const tone = (rate: number, n: number) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 400 * i) / rate))
  for (const rate of [16000, 48000, 44100]) {
    const down = resampler(rate, RATE)
    let got = 0
    let peak = 0
    // A second of sound, in pieces of uneven length.
    const whole = tone(rate, rate)
    for (let at = 0, k = 0; at < whole.length; k++) {
      const size = [480, 1024, 333][k % 3]!
      const out = down(whole.subarray(at, at + size))
      got += out.length
      for (const v of out) peak = Math.max(peak, Math.abs(v))
      at += size
    }
    assert.ok(Math.abs(got - RATE) <= 1, `${rate}: ${got} samples in a second`)
    assert.ok(peak > 0.8 && peak <= 1, `${rate}: a 400 Hz tone keeps its strength (${peak})`)
  }
  const same = new Float32Array([0.1, 0.2])
  assert.equal(resampler(8000, 8000)(same), same)
})

test('what Impulse says goes up to the rate the phone plays at, joined without a jump', () => {
  const up = resampler(RATE, 48000)
  const ramp = Float32Array.from({ length: 320 }, (_, i) => i / 320)
  const a = up(ramp.subarray(0, 160))
  const b = up(ramp.subarray(160))
  assert.ok(Math.abs(a.length + b.length - 1920) <= 6, `${a.length + b.length} samples`)
  const all = [...a, ...b]
  for (let i = 1; i < all.length; i++) assert.ok(all[i]! >= all[i - 1]! && all[i]! - all[i - 1]! < 0.002, `a ramp stays a ramp at ${i}`)
  assert.equal(up(new Float32Array(0)).length, 0)
})

test('sound is cut into 20 ms frames, and what is left over waits for the next piece', () => {
  const cut = framer()
  assert.equal(FRAME, 160)
  assert.deepEqual(cut(new Uint8Array(100)).length, 0)
  const two = cut(Uint8Array.from({ length: 300 }, (_, i) => i & 0xff))
  assert.deepEqual(two.map((f) => f.length), [160, 160])
  assert.equal(two[0]![100], 0, 'the first frame ends with the start of the second piece')
  assert.equal(two[1]![0], 60)
  // Eighty bytes were left over, so eighty more make a frame, and one byte more waits.
  assert.equal(cut(new Uint8Array(80)).length, 1)
  assert.equal(cut(new Uint8Array(1)).length, 0)
  assert.equal(cut(new Uint8Array(159)).length, 1)
})

test("the socket's messages are the ones a phone provider's stream sends", () => {
  assert.deepEqual(JSON.parse(startMessage('0f8fad5b-d9cb-469f-a165-70867728950e')), { event: 'start', start: { streamSid: 'app-0f8fad5b', customParameters: { call: '0f8fad5b-d9cb-469f-a165-70867728950e' } } })
  assert.deepEqual(JSON.parse(mediaMessage('AQID')), { event: 'media', media: { payload: 'AQID' } })
  assert.deepEqual(JSON.parse(STOP_MESSAGE), { event: 'stop' })
  assert.equal(socketFor('https://app.impulse.you'), 'wss://app.impulse.you/api/voice/stream')
  assert.equal(socketFor('http://10.0.2.2:3111/'), 'ws://10.0.2.2:3111/api/voice/stream')
  assert.equal(socketUrl({ protocol: 'https:', host: 'app.impulse.you' }), 'wss://app.impulse.you/api/voice/stream')
  assert.deepEqual(readMessage('{"event":"media","streamSid":"x","media":{"payload":"AQID"}}'), { event: 'media', payload: new Uint8Array([1, 2, 3]) })
  assert.deepEqual(readMessage('{"event":"clear","streamSid":"x"}'), { event: 'clear' })
  assert.equal(readMessage('{"event":"mark"}'), undefined)
  assert.equal(readMessage('not json'), undefined)
})

test('a call made for someone else than was asked is never shown under their name', () => {
  assert.equal(callIsFor(undefined, { to: null }), true, 'their own Impulse')
  assert.equal(callIsFor(undefined, {}), true, 'their own Impulse, from a server that says nothing')
  assert.equal(callIsFor('u-asha', { to: 'u-asha' }), true)
  assert.equal(callIsFor('u-asha', {}), false, 'a server from before this ignores who was named')
  assert.equal(callIsFor('u-asha', { to: null }), false)
  assert.equal(callIsFor('u-asha', { to: 'u-mina' }), false)
  assert.equal(callIsFor(undefined, { to: 'u-mina' }), false)
  assert.ok(!/[:;\u2014]/.test(NOT_YET))
})

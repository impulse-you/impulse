// Sound and maps in Chat, past the arithmetic tests/appchat.test.ts covers: the one voice note player
// (lib/voice-player.ts), a note's real shape worked out on the phone (lib/real-shape.ts), the call's sound and socket
// messages and its audio worklet (lib/call.ts), voice bars in decibels (lib/waveform.ts), and the map and photo
// viewer's edge cases (lib/map.ts, lib/viewer.ts).
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { El, as, clock, noStorage, put, settle, storage, win } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'

const player = await import('../web/src/lib/voice-player.ts')
const { realShape } = await import('../web/src/lib/real-shape.ts')
const call = await import('../web/src/lib/call.ts')
const { BARS, level, toBars } = await import('../web/src/lib/waveform.ts')
const { mapApps, tilesFor, tileUrl } = await import('../web/src/lib/map.ts')
const { clampPan, fromThumb } = await import('../web/src/lib/viewer.ts')

// ---- The voice note player ------------------------------------------------------------------------------------------

/** An <audio> element: plays when asked (or refuses, as a phone does without a tap), and reports as the page hears. */
class Sound extends EventTarget {
  static made: Sound[] = []
  static refuse = false
  src = ''
  preload = ''
  currentTime = 0
  duration = NaN
  playbackRate = 1
  log: string[] = []
  constructor() {
    super()
    Sound.made.push(this)
  }
  play() {
    this.log.push(`play ${this.src} at ${this.playbackRate}`)
    if (Sound.refuse) return Promise.reject(new DOMException('no tap yet', 'NotAllowedError'))
    this.dispatchEvent(new Event('play'))
    return Promise.resolve()
  }
  pause() {
    this.log.push('pause')
    this.dispatchEvent(new Event('pause'))
  }
  report(type: string, o: Partial<Pick<Sound, 'currentTime' | 'duration'>> = {}) {
    Object.assign(this, o)
    this.dispatchEvent(new Event(type))
  }
}
const note = (id: string, seconds?: number): Parameters<typeof player.play>[0] => ({ id, thread: 'impulse', src: `/v/${id}.ogg`, from: 'Impulse', ...(seconds ? { seconds } : {}) })

test('one sound at a time: starting one pauses the one before, never itself', () => {
  const a = new Sound()
  const b = new Sound()
  player.claimSound(as(a))
  player.claimSound(as(a))
  assert.deepEqual(a.log, [])
  player.claimSound(as(b))
  assert.deepEqual(a.log, ['pause'])
  player.claimSound(undefined)
  assert.deepEqual(b.log, ['pause'])
})

test('the player: play, pause, resume where it was, seek, speed, and the next note in a row', async (t) => {
  const time = clock(t)
  t.after(put({ Audio: Sound, window: win() }))
  const h = mount(() => player.useVoicePlayer())
  const a = note('a', 12)
  const b = note('b', 7)
  player.setOrder('impulse', [a, b, undefined, note('c')])

  player.play(a)
  const el = Sound.made.at(-1)!
  await settle()
  assert.deepEqual([h.result.note?.id, h.result.playing, h.result.len, h.result.at], ['a', true, 12, 0])
  el.report('timeupdate', { currentTime: 3 })
  el.report('durationchange', { duration: Infinity })
  el.report('loadedmetadata', { duration: 12.4 })
  await settle()
  assert.deepEqual([h.result.at, h.result.len], [3, 12.4], 'a length the phone cannot know yet is not taken')

  player.toggle(a)
  await settle()
  assert.equal(h.result.playing, false)
  player.toggle(a)
  assert.equal(el.src, '/v/a.ogg')
  assert.equal(el.currentTime, 3, 'resumed where it was, not started again')

  player.nextRate()
  player.nextRate()
  assert.equal(el.playbackRate, 2)
  player.nextRate()
  assert.equal(el.playbackRate, 1, '1, 1.5, 2, and round again')
  player.nextRate()
  await settle()
  assert.equal(h.result.rate, 1.5)

  // Seeking another note makes it the one shown, paused, at that point; out of range is held to its ends.
  player.seek(b, 0.5)
  await settle()
  assert.deepEqual([h.result.note?.id, h.result.playing, el.src, el.currentTime, h.result.at], ['b', false, '/v/b.ogg', 3.5, 3.5])
  player.seek(b, 4)
  assert.equal(el.currentTime, 7)
  player.seek(b, -1)
  assert.equal(el.currentTime, 0)
  player.seek(note('unknown'), 0.5)
  assert.equal(el.currentTime, 0, 'a note of unknown length cannot be moved in')

  // Played to its end: heard, and the note straight after it plays a quarter second later, at the chosen speed.
  player.play(a)
  el.report('ended')
  await settle()
  assert.ok(h.result.heard.has('a'))
  assert.equal(h.result.at, 0)
  time.tick(250)
  await settle()
  assert.deepEqual([h.result.note?.id, el.log.at(-1)], ['b', 'play /v/b.ogg at 1.5'])
  el.report('ended')
  time.tick(250)
  await settle()
  assert.equal(h.result.note, undefined, 'a message between them ends the run')
  assert.ok(h.result.heard.has('b'))
  h.unmount()
})

test('a note the phone cannot play says so, one it will not start yet stops, and ✕ forgets it', async (t) => {
  t.after(put({ Audio: Sound, window: win() }))
  const h = mount(() => player.useVoicePlayer())
  const el = Sound.made.at(-1) ?? new Sound()
  player.play(note('x', 5))
  const audio = Sound.made.at(-1)!
  audio.report('error')
  await settle()
  assert.equal(h.result.failed, true)
  assert.equal(h.result.playing, false)
  player.play(note('y', 5))
  await settle()
  assert.equal(h.result.failed, false, 'a new note starts with a clean slate')
  assert.equal(h.result.playing, true)
  Sound.refuse = true
  t.after(() => void (Sound.refuse = false))
  player.play(note('z', 5))
  await settle()
  assert.equal(h.result.playing, false, 'refused without a tap')
  player.stop()
  await settle()
  assert.deepEqual([h.result.note, h.result.playing, h.result.at], [undefined, false, 0])
  Sound.refuse = false
  player.play(note('w', 5))
  await settle()
  assert.equal(h.result.note?.id, 'w')
  audio.report('ended')
  await settle()
  assert.equal(h.result.note, undefined, 'a note with nothing after it: the bar goes')
  player.play(note('w', 5))
  player.play({ ...note('gap'), src: '' })
  await settle()
  assert.equal(h.result.note, undefined, 'nothing to play')
  assert.equal(Sound.made.length, Sound.made.indexOf(el) + 1, 'one audio element for every note')
  h.unmount()
})

// ---- A note's real shape --------------------------------------------------------------------------------------------

/** A page that can fetch and decode sound, with a stand-in for being scrolled into view. */
function shapes(t: TestContext, o: { store?: Storage; decode?: (b: ArrayBuffer) => Promise<{ duration: number; getChannelData: () => Float32Array }>; ctx?: 'none' | 'webkit' } = {}) {
  const asked: string[] = []
  const answers = new Map<string, { ok: boolean; bytes: number }>()
  const waiting: Array<() => void> = []
  const watchers: Array<{ seen: (e: Array<{ isIntersecting: boolean }>) => void; el?: unknown; gone: boolean }> = []
  class Ctx {
    decodeAudioData = o.decode ?? (async () => ({ duration: 30, getChannelData: () => new Float32Array(8000).map((_, i) => (i > 6000 ? 0.9 : 0.1)) }))
  }
  const store = o.store ?? storage()
  t.after(
    put({
      localStorage: store,
      window: win(o.ctx === 'none' ? {} : o.ctx === 'webkit' ? { webkitOfflineAudioContext: Ctx } : { OfflineAudioContext: Ctx }),
      fetch: (src: string) => {
        asked.push(src)
        const a = answers.get(src) ?? { ok: true, bytes: 1000 }
        return new Promise((ok) => waiting.push(() => ok({ ok: a.ok, arrayBuffer: async () => new ArrayBuffer(a.bytes) })))
      },
      IntersectionObserver: class {
        w: (typeof watchers)[number]
        constructor(seen: (e: Array<{ isIntersecting: boolean }>) => void) {
          this.w = { seen, gone: false }
          watchers.push(this.w)
        }
        observe(el: unknown) {
          this.w.el = el
        }
        disconnect() {
          this.w.gone = true
        }
      },
    }),
  )
  return {
    store,
    asked,
    answers,
    watchers,
    /** Scrolls the note's bubble (the nth watched) into view, or near it. */
    show: (i: number, isIntersecting = true) => watchers[i]!.seen([{ isIntersecting }]),
    /** Lets the fetches under way finish, and what follows them. */
    async arrive() {
      for (const w of waiting.splice(0)) w()
      await settle(6)
    },
  }
}
const want = (id: string, src = `/v/${id}.ogg`) => {
  const got: number[][] = []
  const stop = realShape(as(new El('div')), src, id, (bars) => void got.push(bars))
  return { got, stop }
}

test('a note’s shape is worked out once it comes into view, from its loudness, and kept on the phone', async (t) => {
  const page = shapes(t)
  const n = want('n1')
  assert.deepEqual(page.asked, [], 'nothing fetched before it is seen')
  page.show(0, false)
  assert.deepEqual(page.asked, [])
  page.show(0)
  assert.equal(page.watchers[0]!.gone, true, 'watched only until seen')
  assert.deepEqual(page.asked, ['/v/n1.ogg'])
  await page.arrive()
  assert.equal(n.got.length, 1)
  assert.equal(n.got[0]!.length, 40)
  assert.equal(Math.max(...n.got[0]!), 100)
  assert.deepEqual(JSON.parse(page.store.getItem('impulse:shape:n1')!), n.got[0])
  // Drawn again: from the phone, at once, with nothing fetched.
  const again = want('n1')
  assert.deepEqual(again.got, n.got)
  assert.equal(page.watchers.length, 1)
})

test('at most two notes are worked out at a time', async (t) => {
  const page = shapes(t)
  const notes = ['a', 'b', 'c'].map((id) => want(id))
  notes.forEach((_, i) => page.show(i))
  assert.deepEqual(page.asked, ['/v/a.ogg', '/v/b.ogg'])
  await page.arrive()
  assert.deepEqual(page.asked, ['/v/a.ogg', '/v/b.ogg', '/v/c.ogg'], 'the third once one is done')
  await page.arrive()
  assert.deepEqual(notes.map((x) => x.got.length), [1, 1, 1])
})

test('a note that cannot be worked out here is remembered as such and never fetched again', async (t) => {
  const page = shapes(t)
  page.answers.set('/v/gone.ogg', { ok: false, bytes: 0 })
  page.answers.set('/v/huge.ogg', { ok: true, bytes: 12 * 1024 * 1024 + 1 })
  const gone = want('gone')
  const huge = want('huge')
  page.show(0)
  page.show(1)
  await page.arrive()
  assert.deepEqual([gone.got, huge.got], [[], []])
  assert.deepEqual([page.store.getItem('impulse:shape:gone'), page.store.getItem('impulse:shape:huge')], ['0', '0'])
  const again = want('gone')
  assert.deepEqual(again.got, [])
  assert.equal(page.watchers.length, 2, 'not watched again')
  again.stop()
  // Exactly 12 MB is still worked out.
  page.answers.set('/v/edge.ogg', { ok: true, bytes: 12 * 1024 * 1024 })
  const edge = want('edge')
  page.show(2)
  await page.arrive()
  assert.equal(edge.got.length, 1)
})

test('longer than 15 minutes, undecodable, or no way to decode: the made-up shape stays', async (t) => {
  const long = shapes(t, { decode: async () => ({ duration: 15 * 60 + 1, getChannelData: () => new Float32Array(10) }) })
  const a = want('long')
  long.show(0)
  await long.arrive()
  assert.deepEqual([a.got, long.store.getItem('impulse:shape:long')], [[], '0'])
})

test('a format the phone cannot decode is remembered as one', async (t) => {
  const bad = shapes(t, { decode: async () => Promise.reject(new DOMException('Unable to decode', 'EncodingError')) })
  const b = want('bad')
  bad.show(0)
  await bad.arrive()
  assert.deepEqual([b.got, bad.store.getItem('impulse:shape:bad')], [[], '0'])
})

test('a browser with no decoder is remembered as one', async (t) => {
  const none = shapes(t, { ctx: 'none' })
  const c = want('none')
  none.show(0)
  await none.arrive()
  assert.deepEqual([c.got, none.store.getItem('impulse:shape:none')], [[], '0'])
})

test('an older Safari’s webkit decoder is used', async (t) => {
  const page = shapes(t, { ctx: 'webkit' })
  const d = want('webkit')
  page.show(0)
  await page.arrive()
  assert.equal(d.got.length, 1)
})

test('a note scrolled away before its turn is not worked out; one stopped mid-way is kept but not drawn', async (t) => {
  const page = shapes(t)
  const notes = ['p', 'q', 'r', 's'].map((id) => want(id))
  notes[3]!.stop()
  page.show(3)
  notes.slice(0, 3).forEach((_, i) => page.show(i))
  assert.deepEqual(page.asked, ['/v/p.ogg', '/v/q.ogg'])
  notes[2]!.stop()
  notes[0]!.stop()
  await page.arrive()
  assert.deepEqual(page.asked, ['/v/p.ogg', '/v/q.ogg'], 'r was waiting, and is not fetched')
  assert.deepEqual(notes.map((x) => x.got.length), [0, 1, 0, 0])
  assert.ok(page.store.getItem('impulse:shape:p'), 'p was worked out, so it is kept for next time')
})

test('with nothing kept on the phone, the shape is still worked out, each time', async (t) => {
  const page = shapes(t, { store: noStorage() })
  const n = want('nokeep')
  page.show(0)
  await page.arrive()
  assert.equal(n.got.length, 1)
  const failing = shapes(t, { store: noStorage(), decode: async () => Promise.reject(new Error('x')) })
  const f = want('nokeep2')
  failing.show(failing.watchers.length - 1)
  await failing.arrive()
  assert.deepEqual(f.got, [])
})

// ---- The call ------------------------------------------------------------------------------------------------------

test('a call’s socket: its address, its first message, and sound as base64', () => {
  assert.equal(call.socketUrl({ protocol: 'https:', host: 'app.impulse.you' }), 'wss://app.impulse.you/api/voice/stream')
  assert.equal(call.socketUrl({ protocol: 'http:', host: 'localhost:5173' }), 'ws://localhost:5173/api/voice/stream')
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
  assert.deepEqual(JSON.parse(call.startMessage(id)), { event: 'start', start: { streamSid: 'app-0f8fad5b', customParameters: { call: id } } })
  assert.deepEqual(JSON.parse(call.mediaMessage('AAEC')), { event: 'media', media: { payload: 'AAEC' } })
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
  assert.equal(call.toBase64(bytes), Buffer.from(bytes).toString('base64'))
  assert.deepEqual(call.fromBase64(call.toBase64(bytes)), bytes)
  assert.deepEqual(call.fromBase64(''), new Uint8Array(0))
  assert.equal((call.FRAME / call.RATE) * 1000, 20, 'a frame is 20 ms')
})

test('the call’s worklet sends the microphone in 20 ms frames, plays what is queued, and stops at once on "clear"', () => {
  const made: Record<string, new () => { port: { posted: Float32Array[]; onmessage: ((e: { data: unknown }) => void) | null }; process: (i: Float32Array[][], o: Float32Array[][]) => boolean }> = {}
  class AudioWorkletProcessor {
    port = { posted: [] as Float32Array[], onmessage: null, postMessage(d: Float32Array) { this.posted.push(d) } }
  }
  new Function('AudioWorkletProcessor', 'registerProcessor', call.WORKLET)(AudioWorkletProcessor, (name: string, c: (typeof made)[string]) => (made[name] = c))
  const w = new made['impulse-call']!()
  const mic = (from: number) => Float32Array.from({ length: 128 }, (_, i) => (from + i) / 1000)
  const out = () => [new Float32Array(128)]
  assert.equal(w.process([[mic(0)]], [out()]), true, 'kept running')
  assert.equal(w.port.posted.length, 0, 'not a whole frame yet')
  w.process([[mic(128)]], [out()])
  assert.equal(w.port.posted.length, 1)
  assert.equal(w.port.posted[0]!.length, call.FRAME)
  assert.equal(w.port.posted[0]![159], Math.fround(159 / 1000))
  // Impulse speaking: queued pieces play in order, then silence.
  w.port.onmessage!({ data: Float32Array.from({ length: 100 }, () => 0.5) })
  w.port.onmessage!({ data: Float32Array.from({ length: 50 }, () => -0.5) })
  const o1 = out()
  w.process([], [o1])
  assert.deepEqual([o1[0]![0], o1[0]![99], o1[0]![100], o1[0]![127]], [0.5, 0.5, -0.5, -0.5])
  const o2 = out()
  w.process([[]], [o2])
  assert.deepEqual([o2[0]![0], o2[0]![21], o2[0]![22]], [-0.5, -0.5, 0])
  // Spoken over: what is queued is dropped.
  w.port.onmessage!({ data: Float32Array.from({ length: 300 }, () => 0.25) })
  const o3 = out()
  w.process([], [o3])
  w.port.onmessage!({ data: 'clear' })
  const o4 = out()
  w.process([], [o4])
  assert.deepEqual([o3[0]![127], o4[0]![0]], [0.25, 0])
  assert.equal(w.process([], []), true, 'no output to fill')
})

// ---- Voice bars, maps and the photo viewer --------------------------------------------------------------------------

test('a voice level is read in decibels: -50 dB and quieter nothing, full scale the whole height', () => {
  const db = (peak: number) => Math.min(1, Math.max(0, (20 * Math.log10(peak / 128) + 50) / 50))
  for (const peak of [1, 4, 32, 64, 100, 127]) {
    assert.equal(level(new Uint8Array([128, 128 + peak, 128])), db(peak), `+${peak}`)
    assert.equal(level(new Uint8Array([128 - peak])), db(peak), `-${peak}, the same as +${peak}`)
  }
  assert.ok(Math.abs(level(new Uint8Array([192])) - 0.8796) < 1e-4, 'half scale is -6 dB, most of the height')
  assert.ok(level(new Uint8Array([129])) > 0.15, 'the quietest sound a byte can hold still shows (-42 dB)')
  assert.equal(level(new Uint8Array(0)), 0)
  // Fewer samples than bars: each sample spreads over the bars it covers; silence draws the smallest bars.
  const few = toBars([0.1, 1, 0.1, 0.5])
  assert.equal(few.length, BARS)
  assert.deepEqual([few[0], few[10], few[20], few[39]], [10, 100, 10, 50])
  assert.deepEqual(toBars([0, 0, 0], 4), [8, 8, 8, 8])
  assert.deepEqual(toBars([0.5], 2), [100, 100])
})

test('the map near the top of the world, across the date line, and a place with no name', () => {
  // At zoom 1 the world is two tiles across and two down; a box at the very top has no row above it.
  const top = tilesFor(85.05, 0, 256, 256, 1)
  assert.ok(top.every((t) => t.y >= 0 && t.y < 2))
  // A box straddling the date line takes its tiles from both ends of the world.
  const line = tilesFor(0, 179.99, 512, 10, 3)
  assert.deepEqual([...new Set(line.map((t) => t.x))].sort((a, b) => a - b), [0, 6, 7])
  assert.ok(mapApps({ lat: 1.5, lon: 2.5 }, true)[0]!.url.endsWith('q=1.5%2C2.5'), 'no name: the point itself')
  // Tiles come from our own server, never the map provider's.
  assert.deepEqual(line.map(tileUrl).slice(0, 2), [`/api/chat/tile/3/${line[0]!.x}/${line[0]!.y}`, `/api/chat/tile/3/${line[1]!.x}/${line[1]!.y}`])
  assert.equal(tileUrl({ z: 15, x: 23380, y: 15200 }), '/api/chat/tile/15/23380/15200')
})

test('the viewer with a picture of no size does not divide by nothing', () => {
  assert.deepEqual(fromThumb({ left: 0, top: 0, width: 50, height: 40 }, { left: 0, top: 0, width: 0, height: 0 }), { x: 25, y: 20, s: 50 })
  assert.deepEqual(clampPan({ x: -5, y: 5, z: 1 }, 0, 0, 390, 800), { x: 0, y: 0, z: 1 })
})

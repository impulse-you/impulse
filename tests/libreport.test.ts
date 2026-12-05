// What the page reports and plays: Google Tag Manager on the public pages only (lib/analytics.ts), a slow first load
// explained to the server (lib/rum.ts), the two small sounds inside a chat (lib/sounds.ts), and the owner's keyboard
// trace (lib/trace.ts). Each keeps state for the life of the page, so each test below picks up where the one
// before it left that state, in the order a visit would.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { El, clock, media, put, settle, win } from './helpers/browser.ts'

const analytics = await import('../web/src/lib/analytics.ts')
const { contentShown } = await import('../web/src/lib/rum.ts')
const sounds = await import('../web/src/lib/sounds.ts')
const { traceKeyboard } = await import('../web/src/lib/trace.ts')

// ---- Google Tag Manager -------------------------------------------------------------------------------------------

function site(t: TestContext, hostname = 'app.impulse.you') {
  const time = clock(t)
  const head: El[] = []
  const replaced: string[] = []
  const w = win() as ReturnType<typeof win> & { dataLayer?: Array<Record<string, unknown>> }
  t.after(put({ window: w, location: { hostname, href: `https://${hostname}/vault`, replace: (u: string) => void replaced.push(u) }, document: { createElement: (tag: string) => new El(tag), head: { appendChild: (e: El) => void head.push(e) } } }))
  return { time, head, replaced, w }
}

test('the tag is never loaded on a page where secrets are typed or shown, nor on a development page', (t) => {
  const s = site(t, 'localhost')
  analytics.track('code_requested')
  analytics.pageChanged('/vault')
  analytics.pageChanged('/signin')
  s.time.tick(5000)
  assert.deepEqual([s.w.dataLayer, s.head, s.replaced], [undefined, [], []])
})

test('on a public page the tag loads once, after the page has drawn, and each page and sign-up step is counted', (t) => {
  const s = site(t)
  analytics.pageChanged('/signin')
  assert.deepEqual(s.w.dataLayer, [{ 'gtm.start': Date.now(), event: 'gtm.js' }, { event: 'page_view', page_path: '/signin' }])
  assert.equal(s.head.length, 0, 'not fetched while the page is still drawing')
  s.time.tick(2000)
  assert.equal(s.head.length, 1)
  assert.deepEqual([s.head[0]!.tagName, s.head[0]!.async, s.head[0]!.src], ['SCRIPT', true, 'https://www.googletagmanager.com/gtm.js?id=GTM-TKGTM48V'])
  analytics.pageChanged('/invite/abc')
  analytics.track('signed_in', { method: 'passkey' })
  s.time.tick(5000)
  assert.equal(s.head.length, 1, 'loaded once')
  assert.deepEqual(s.w.dataLayer!.slice(2), [{ event: 'page_view', page_path: '/invite/abc' }, { event: 'signed_in', method: 'passkey' }])
  // Once loaded, a private page starts again without it.
  analytics.pageChanged('/vault')
  assert.deepEqual(s.replaced, ['https://app.impulse.you/vault'])
  analytics.pageChanged('/start/extra')
  assert.equal(s.replaced.length, 2, 'only the exact public pages')
})

// ---- A slow first load explained ------------------------------------------------------------------------------------

test('a slow first load sends one report of where the time went, with no secret part of any address in it', async (t) => {
  const time = clock(t)
  const beacons: Array<{ url: string; body: Blob }> = []
  const entries = {
    navigation: [{ responseStart: 812.4, responseEnd: 990.6, domContentLoadedEventEnd: 1520.2, redirectCount: 0, nextHopProtocol: 'h3', type: 'navigate' }],
    resource: [
      { name: 'https://app.impulse.you/api/me', startTime: 1600, duration: 120, transferSize: 900, decodedBodySize: 800 },
      { name: 'https://app.impulse.you/s/secret-token/file.pdf', startTime: 1700, duration: 900, transferSize: 0, decodedBodySize: 5000 },
      { name: 'https://app.impulse.you/assets/app.js', startTime: 100, duration: 120, transferSize: 0, decodedBodySize: 0 },
      { name: 'https://fonts.example/font.woff2', startTime: 200, duration: 2000, transferSize: 1, decodedBodySize: 1 },
      { name: 'https://app.impulse.you/api/late', startTime: 3600, duration: 400, transferSize: 1, decodedBodySize: 1 },
    ],
  }
  t.mock.method(performance, 'getEntriesByType', (type: keyof typeof entries) => entries[type])
  t.after(put({ window: win({ __hadBoot: true }), location: { origin: 'https://app.impulse.you', pathname: '/c/secret-code/thanks' }, navigator: { connection: { effectiveType: '3g', rtt: 450 } } }))
  contentShown()
  assert.equal(beacons.length, 0, 'a browser that cannot send one is not counted as the first page')
  put({ navigator: { connection: { effectiveType: '3g', rtt: 450 }, sendBeacon: (url: string, body: Blob) => (beacons.push({ url, body }), true) } })
  time.tick(2000) // the page took three seconds to show
  contentShown()
  contentShown()
  time.tick(1499)
  assert.equal(beacons.length, 0, 'after the page has settled')
  time.tick(1)
  assert.equal(beacons.length, 1, 'one report, for the first page of the visit')
  assert.equal(beacons[0]!.url, '/api/rum')
  assert.equal(beacons[0]!.body.type, 'application/json')
  assert.deepEqual(JSON.parse(await beacons[0]!.body.text()), {
    path: '/c/…/thanks',
    shown: 3000,
    ttfb: 812,
    html: 991,
    ready: 1520,
    redirects: 0,
    proto: 'h3',
    kind: 'navigate',
    net: '3g/450',
    hadData: true,
    calls: [
      { path: '/api/me', start: 1600, ms: 120, cached: false },
      { path: '/s/…/file.pdf', start: 1700, ms: 900, cached: true },
    ],
  })
  time.tick(10_000)
  assert.equal(beacons.length, 1)
})

// ---- The two small sounds --------------------------------------------------------------------------------------------

/** An AudioContext that records each tone: its start, its pitch from and to, and its loudest. */
class Audio {
  static made: Audio[] = []
  state = 'running'
  currentTime = 10
  destination = {}
  tones: Array<{ at: number; from: number; to: number; peak: number; len: number }> = []
  resumed = 0
  constructor() {
    Audio.made.push(this)
  }
  resume() {
    this.resumed++
    return Promise.resolve()
  }
  createOscillator() {
    const tone = { at: 0, from: 0, to: 0, peak: 0, len: 0 }
    this.tones.push(tone)
    return {
      type: '',
      frequency: { setValueAtTime: (v: number, at: number) => Object.assign(tone, { from: v, at: Math.round((at - this.currentTime) * 1000) / 1000 }), exponentialRampToValueAtTime: (v: number, at: number) => Object.assign(tone, { to: v, len: Math.round((at - this.currentTime - tone.at) * 1000) / 1000 }) },
      connect: (g: unknown) => g,
      start: () => {},
      stop: () => {},
    }
  }
  createGain() {
    const tones = this.tones
    return {
      gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: (v: number) => void (v > 0.001 && (tones.at(-1)!.peak = v)) },
      connect: (d: unknown) => d,
    }
  }
}

test('sounds play only once a touch has readied them, only while the chat is in view, and as WhatsApp’s do', (t) => {
  const w = win()
  const doc = { visibilityState: 'visible' }
  t.after(put({ window: w, document: doc }))
  sounds.playSound('sent')
  sounds.readySounds()
  w.dispatchEvent(new Event('touchend'))
  assert.equal(Audio.made.length, 0, 'a device with no sound: nothing, and nothing breaks')
  ;(w as unknown as { webkitAudioContext: typeof Audio }).webkitAudioContext = Audio
  w.dispatchEvent(new Event('mousedown'))
  assert.equal(Audio.made.length, 1, 'readied by the next touch (an older Safari’s AudioContext)')
  const ctx = Audio.made[0]!
  assert.equal(ctx.resumed, 1)
  w.dispatchEvent(new Event('touchend'))
  sounds.readySounds()
  w.dispatchEvent(new Event('touchend'))
  assert.deepEqual([Audio.made.length, ctx.resumed], [1, 1], 'once')

  sounds.playSound('sent')
  assert.deepEqual(ctx.tones, [{ at: 0, from: 520, to: 880, peak: 0.05, len: 0.09 }], 'leaving: one quick rising pop')
  ctx.tones = []
  sounds.playSound('received')
  assert.deepEqual(ctx.tones.map((x) => [x.at, x.from, x.to]), [[0, 740, 700], [0.09, 560, 520]], 'arriving: two soft notes, the second lower')
  ctx.tones = []
  for (const s of ['rec-start', 'rec-stop', 'rec-cancel'] as const) sounds.playSound(s)
  assert.deepEqual(ctx.tones.map((x) => [x.from, x.to]), [[660, 990], [990, 700], [330, 220]], 'rising to start, falling as it is sent, low when thrown away')
  ctx.tones = []
  doc.visibilityState = 'hidden'
  sounds.playSound('received')
  doc.visibilityState = 'visible'
  ctx.state = 'suspended'
  sounds.playSound('received')
  assert.deepEqual(ctx.tones, [], 'not while put away, nor while the phone holds the sound back')
  ctx.state = 'running'
  ctx.createOscillator = () => {
    throw new Error('closed')
  }
  assert.doesNotThrow(() => sounds.playSound('sent'))
})

// ---- The owner's keyboard trace ---------------------------------------------------------------------------------------

test('the keyboard trace sends a start line, then each opening as it settles, and what is left when it stops', async (t) => {
  const time = clock(t)
  const posted: Array<Record<string, unknown>> = []
  const vv = Object.assign(new EventTarget(), { height: 852.4, offsetTop: 0 })
  const w = win({ innerHeight: 852, visualViewport: vv })
  t.after(put({ window: w, screen: { height: 932 }, matchMedia: media({ '(display-mode: standalone)': true }), fetch: async (url: string, init: RequestInit) => (assert.equal(url, '/api/chat/diag'), posted.push(JSON.parse(String(init.body))), new Response('{}')) }))
  const stop = traceKeyboard()
  assert.deepEqual(posted[0], { start: true, inner: 852, screen: 932, vv: 852, standalone: true })
  assert.equal(posted.length, 1)
  time.tick(180)
  w.dispatchEvent(new Event('focusin'))
  Object.assign(vv, { height: 516, offsetTop: 12.6 })
  vv.dispatchEvent(new Event('resize'))
  vv.dispatchEvent(new Event('scroll'))
  time.tick(899)
  assert.equal(posted.length, 1, 'waiting for it to settle')
  time.tick(1)
  assert.deepEqual(posted[1], { inner: 852, screen: 932, standalone: true, rows: [[180, 'in', 852, 0], [180, 'r', 516, 13], [180, 's', 516, 13]] })
  time.tick(40)
  w.dispatchEvent(new Event('focusout'))
  stop()
  assert.deepEqual(posted[2]!.rows, [[1120, 'out', 516, 13]], 'what is left goes as it stops')
  vv.dispatchEvent(new Event('resize'))
  time.tick(1000)
  stop()
  assert.equal(posted.length, 3, 'nothing heard once stopped, and nothing left to send')
  await settle()
})

test('the keyboard trace holds at most 240 rows a post and 30 posts in all; a phone without a visual viewport sends nothing', (t) => {
  const time = clock(t)
  let posts = 0
  const sizes: number[] = []
  const vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 })
  t.after(put({ window: win({ visualViewport: vv }), screen: { height: 900 }, matchMedia: media({}), fetch: async (_u: string, init: RequestInit) => (posts++, sizes.push((JSON.parse(String(init.body)).rows ?? []).length), new Response('{}')) }))
  const stop = traceKeyboard()
  for (let i = 0; i < 300; i++) vv.dispatchEvent(new Event('resize'))
  time.tick(900)
  assert.deepEqual(sizes, [0, 240])
  for (let i = 0; i < 40; i++) {
    vv.dispatchEvent(new Event('resize'))
    time.tick(900)
  }
  assert.equal(posts, 31, 'the start line and 30 more')
  stop()
  // A post that fails is let go, quietly.
  put({ fetch: async () => Promise.reject(new TypeError('fetch failed')) })
  const offline = traceKeyboard()
  vv.dispatchEvent(new Event('resize'))
  offline()
  put({ window: win() })
  const none = traceKeyboard()
  none()
  assert.equal(posts, 31)
})

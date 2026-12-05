// lib/image.ts: what a picture or a video gets before it is sent. A picture's long edge comes down to 1600 px as a
// JPEG (a small JPEG is left as it is, a GIF or SVG always); a video goes as it is, with its size, length and first
// frame. Both get a tiny preview. The browser's decoding and drawing are stand-ins that record what was asked.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { clock, put, settle, win } from './helpers/browser.ts'

const { LONG_EDGE, prepareImage, prepareVideo } = await import('../web/src/lib/image.ts')

interface Canvas { width: number; height: number; drawn: unknown[][]; asked: Array<[string, number]> }
/** A page that can decode and draw. `sizes` is each picture's size by file name; the rest says how drawing goes. */
function page(t: TestContext, o: { sizes?: Record<string, [number, number]>; preview?: number; noBlob?: boolean; noContext?: boolean; posterFails?: boolean } = {}) {
  const canvases: Canvas[] = []
  const videos: Video[] = []
  const decoded: string[] = []
  t.after(
    put({
      window: win(),
      createImageBitmap: async (f: File) => {
        decoded.push(f.name)
        const s = o.sizes?.[f.name]
        if (!s) throw new Error('not a picture')
        return { width: s[0], height: s[1] }
      },
      document: {
        createElement: (tag: string) => {
          if (tag === 'video') {
            const v = new Video()
            videos.push(v)
            return v
          }
          const c: Canvas & Record<string, unknown> = {
            width: 0,
            height: 0,
            drawn: [],
            asked: [],
            getContext: () => (o.noContext ? null : { drawImage: (...a: unknown[]) => void c.drawn.push(a) }),
            toDataURL: (type: string, q: number) => (c.asked.push([type, q]), `data:image/jpeg;base64,${'A'.repeat(o.preview ?? 600)}`),
            toBlob: (done: (b: Blob | null) => void, type: string, q: number) => {
              c.asked.push([type, q])
              if (o.posterFails && c.width <= 480 && c.width > 24) throw new Error('tainted')
              done(o.noBlob ? null : new Blob([`${c.width}x${c.height}`], { type }))
            },
          }
          canvases.push(c)
          return c
        },
      },
    }),
  )
  const revoked: string[] = []
  t.mock.method(URL, 'createObjectURL', () => 'blob:video')
  t.mock.method(URL, 'revokeObjectURL', (u: string) => void revoked.push(u))
  return { canvases, videos, decoded, revoked }
}
const file = (name: string, type: string, bytes = 1000) => new File([new Uint8Array(bytes)], name, { type })

test('a GIF or an SVG goes untouched: a moving picture would become one still frame', async (t) => {
  const p = page(t, { sizes: { 'a.gif': [10, 10] } })
  for (const f of [file('a.gif', 'image/gif'), file('b.svg', 'image/svg+xml')]) {
    const r = await prepareImage(f)
    assert.deepEqual(r, { blob: f, mime: f.type, name: f.name })
  }
  assert.deepEqual(p.decoded, [], 'not even decoded')
})

test('a large picture is brought down to 1600 px on its long edge, as a JPEG, with a tiny preview', async (t) => {
  const p = page(t, { sizes: { 'IMG_0001.PNG': [4000, 3000], 'tall.heic': [3024, 4032] } })
  const r = await prepareImage(file('IMG_0001.PNG', 'image/png'))
  assert.equal(LONG_EDGE, 1600)
  assert.deepEqual([r.mime, r.name, r.w, r.h], ['image/jpeg', 'IMG_0001.jpg', 1600, 1200])
  assert.equal(await r.blob.text(), '1600x1200')
  const [preview, full] = p.canvases
  assert.deepEqual([preview!.width, preview!.height, preview!.asked], [24, 18, [['image/jpeg', 0.5]]], 'the preview: 24 px on its long edge')
  assert.deepEqual([full!.width, full!.height, full!.asked, full!.drawn[0]!.slice(1)], [1600, 1200, [['image/jpeg', 0.82]], [0, 0, 1600, 1200]])
  assert.match(r.thumb!, /^data:image\/jpeg;base64,/)
  const tall = await prepareImage(file('tall.heic', 'image/heic'))
  assert.deepEqual([tall.name, tall.w, tall.h], ['tall.jpg', 1200, 1600])
})

test('a small JPEG under 1.2 MB is sent as it is; over it, or not a JPEG, it is drawn again', async (t) => {
  const p = page(t, { sizes: { 'small.jpg': [800, 600], 'heavy.jpg': [1200, 900], 'shot.png': [800, 600], photo: [100, 100] } })
  const small = file('small.jpg', 'image/jpeg', 1_199_999)
  const r = await prepareImage(small)
  assert.equal(r.blob, small)
  assert.deepEqual([r.mime, r.name, r.w, r.h, !!r.thumb], ['image/jpeg', 'small.jpg', 800, 600, true])
  assert.equal(p.canvases.length, 1, 'only the preview was drawn')
  const heavy = await prepareImage(file('heavy.jpg', 'image/jpeg', 1_200_000))
  assert.deepEqual([heavy.name, heavy.w, heavy.h, await heavy.blob.text()], ['heavy.jpg', 1200, 900, '1200x900'])
  const shot = await prepareImage(file('shot.png', 'image/png'))
  assert.deepEqual([shot.mime, shot.name], ['image/jpeg', 'shot.jpg'])
  const bare = await prepareImage(file('photo', ''))
  assert.equal(bare.name, 'photo.jpg', 'a name with no ending gets one')
})

test('anything that cannot be decoded or drawn here goes as it is', async (t) => {
  page(t)
  const unknown = file('scan.tiff', '')
  assert.deepEqual(await prepareImage(unknown), { blob: unknown, mime: 'image/jpeg', name: 'scan.tiff' })
})

test('a picture the canvas will not encode keeps its own bytes and its size', async (t) => {
  page(t, { sizes: { 'big.png': [4000, 3000] }, noBlob: true })
  const big = file('big.png', 'image/png')
  const r = await prepareImage(big)
  assert.deepEqual([r.blob, r.mime, r.w, r.h], [big, 'image/png', 4000, 3000])
})

test('the preview is left out when it would be more than a small part of the message, or cannot be drawn', async (t) => {
  page(t, { sizes: { 'a.jpg': [800, 600] }, preview: 2800 })
  assert.equal((await prepareImage(file('a.jpg', 'image/jpeg'))).thumb, undefined)
  t.mock.restoreAll()
  page(t, { sizes: { 'a.jpg': [800, 600] }, preview: 2700 })
  assert.ok((await prepareImage(file('a.jpg', 'image/jpeg'))).thumb, 'just under the limit')
  t.mock.restoreAll()
  page(t, { sizes: { 'b.jpg': [800, 600] }, noContext: true })
  const r = await prepareImage(file('b.jpg', 'image/jpeg'))
  assert.deepEqual([r.thumb, r.w], [undefined, 800])
})

class Video {
  videoWidth = 0
  videoHeight = 0
  duration = NaN
  currentTime = 0
  muted = false
  playsInline = false
  preload = ''
  src = ''
  loads = 0
  removed: string[] = []
  onloadedmetadata: (() => void) | null = null
  onseeked: (() => Promise<void>) | null = null
  onerror: (() => void) | null = null
  load() {
    this.loads++
  }
  removeAttribute(name: string) {
    this.removed.push(name)
  }
}

test('a video goes as it is, with its size, length, a preview and its first frame as a picture', async (t) => {
  const p = page(t)
  const f = file('clip.mov', 'video/quicktime')
  const done = prepareVideo(f)
  const v = p.videos[0]!
  assert.deepEqual([v.muted, v.playsInline, v.preload, v.src, v.loads], [true, true, 'auto', 'blob:video', 1])
  Object.assign(v, { duration: 9.6, videoWidth: 1920, videoHeight: 1080 })
  v.onloadedmetadata!()
  assert.equal(v.currentTime, 0.5, 'a little in, past a black first frame')
  await v.onseeked!()
  const r = await done
  assert.deepEqual([r.blob, r.mime, r.name, r.w, r.h, r.seconds], [f, 'video/quicktime', 'clip.mov', 1920, 1080, 10])
  assert.match(r.thumb!, /^data:/)
  assert.equal(await r.poster!.text(), '480x270', 'the first frame, 480 px on its long edge')
  assert.deepEqual([p.revoked, v.removed], [['blob:video'], ['src']], 'the video is let go')
})

test('a very short video is read at its middle, and one of unknown length just past its start', async (t) => {
  clock(t)
  const p = page(t)
  void prepareVideo(file('a.mp4', 'video/mp4'))
  const short = p.videos[0]!
  short.duration = 0.6
  short.onloadedmetadata!()
  assert.equal(short.currentTime, 0.3)
  void prepareVideo(file('b.webm', 'video/webm'))
  const live = p.videos[1]!
  live.duration = Infinity
  live.onloadedmetadata!()
  assert.equal(live.currentTime, 0.1)
  // No picture to take (sound only): its length alone, once.
  const sound = prepareVideo(file('c.mp4', ''))
  const s = p.videos[2]!
  s.duration = 61.4
  await s.onseeked!()
  assert.deepEqual(await sound, { blob: (await sound).blob, mime: 'video/mp4', name: 'c.mp4', seconds: 61 })
  live.onerror!()
})

test('a video whose frame cannot be drawn still goes with its size; one the phone cannot open goes as it is', async (t) => {
  const p = page(t, { posterFails: true })
  const a = prepareVideo(file('a.mp4', 'video/mp4'))
  const v = p.videos[0]!
  Object.assign(v, { duration: Infinity, videoWidth: 640, videoHeight: 480 })
  await v.onseeked!()
  const r = await a
  assert.deepEqual([r.w, r.h, r.seconds, r.poster], [640, 480, undefined, undefined])
  const b = prepareVideo(file('b.mp4', 'video/mp4'))
  p.videos[1]!.onerror!()
  const rb = await b
  assert.deepEqual(Object.keys(rb), ['blob', 'mime', 'name'])
  // Reported twice (an error after the frame): answered once.
  p.videos[1]!.onerror!()
})

test('a video the phone never reports on goes after 6 seconds, with whatever it learned', async (t) => {
  const time = clock(t)
  const p = page(t)
  let got = undefined as Awaited<ReturnType<typeof prepareVideo>> | undefined
  void prepareVideo(file('slow.mp4', 'video/mp4')).then((r) => (got = r))
  const v = p.videos[0]!
  Object.assign(v, { videoWidth: 1280, videoHeight: 720, duration: 30.4 })
  time.tick(5999)
  await settle()
  assert.equal(got === undefined, true, 'not yet')
  time.tick(1)
  await settle()
  assert.deepEqual([got?.w, got?.h, got?.seconds, got?.thumb], [1280, 720, 30, undefined])
  let none = undefined as Awaited<ReturnType<typeof prepareVideo>> | undefined
  void prepareVideo(file('dark.mp4', 'video/mp4')).then((r) => (none = r))
  time.tick(6000)
  await settle()
  assert.deepEqual(Object.keys(none!), ['blob', 'mime', 'name'], 'nothing learned: the video alone')
  let endless = undefined as Awaited<ReturnType<typeof prepareVideo>> | undefined
  void prepareVideo(file('live.mp4', 'video/mp4')).then((r) => (endless = r))
  Object.assign(p.videos[2]!, { videoWidth: 100, videoHeight: 100, duration: Infinity })
  time.tick(6000)
  await settle()
  assert.deepEqual([endless?.w, endless?.seconds], [100, undefined])
})

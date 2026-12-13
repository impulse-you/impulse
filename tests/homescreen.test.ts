// Impulse on the home screen: what a phone needs to offer it as an app, and who is shown how to add it.
import { LIGHT } from '../shared/tokens.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { browser, insideAnotherApp, noDialogNote, platform, shouldOffer } from '../web/src/lib/install.ts'
import { DEMO, demoNote, listStepFor, stepsFor, videoStepAt } from '../web/src/lib/install-steps.ts'

const pub = new URL('../web/public/', import.meta.url)
const read = (p: string) => readFileSync(new URL(p.replace(/^\//, ''), pub))

test('the manifest makes it an app: standalone, its own icons for every shape, and shortcuts', () => {
  const m = JSON.parse(read('manifest.webmanifest').toString())
  assert.deepEqual([m.name, m.short_name, m.display, m.start_url, m.scope, m.id], ['Impulse', 'Impulse', 'standalone', '/', '/', '/'])
  assert.deepEqual([m.background_color, m.theme_color], [LIGHT.paper, LIGHT.paper], 'the splash screen and the status bar match the page')
  const icons = m.icons as Array<{ src: string; sizes: string; purpose: string; type: string }>
  assert.deepEqual(icons.map((i) => `${i.sizes} ${i.purpose}`).sort(), ['192x192 any', '192x192 maskable', '512x512 any', '512x512 maskable'])
  for (const i of icons) {
    const png = PNG.sync.read(read(i.src))
    assert.equal(`${png.width}x${png.height}`, i.sizes, i.src)
    if (i.purpose === 'maskable') {
      // Android cuts these to a circle or a rounded square: the corners must be background, not transparent,
      // and the mark must sit inside the middle of the image.
      const at = (x: number, y: number) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4)]
      const paper = [1, 3, 5].map((n) => parseInt(LIGHT.paper.slice(n, n + 2), 16))
      assert.deepEqual(at(0, 0), [...paper, 255], `${i.src} is the paper to the corner`)
      assert.deepEqual(at(png.width - 1, png.height - 1), [...paper, 255])
      const dark: Array<[number, number]> = []
      for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) if (png.data[(y * png.width + x) * 4]! < 128) dark.push([x, y])
      const r = Math.max(...dark.map(([x, y]) => Math.hypot(x - png.width / 2, y - png.height / 2)))
      assert.ok(r <= png.width * 0.4, `${i.src}: the mark stays inside the safe circle (reaches ${Math.round((r / png.width) * 100)}% of the width from the centre)`)
    }
  }
  assert.deepEqual((m.shortcuts as Array<{ name: string; url: string }>).map((s) => [s.name, s.url]), [['Vault', '/vault'], ['Connections', '/connections'], ['Settings', '/settings']])
})

test('the page tells an iPhone it is an app, with an opaque icon', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8')
  for (const must of [/<link rel="manifest" href="\/manifest\.webmanifest"/, /name="apple-mobile-web-app-capable" content="yes"/, /name="mobile-web-app-capable" content="yes"/, /name="apple-mobile-web-app-title" content="Impulse"/, /name="apple-mobile-web-app-status-bar-style" content="default"/, /rel="apple-touch-icon" href="\/brand\/home-touch\.png"/, /viewport-fit=cover/]) assert.match(html, must)
  const touch = PNG.sync.read(read('brand/home-touch.png'))
  assert.equal(`${touch.width}x${touch.height}`, '180x180')
  assert.equal(touch.data[3], 255, 'an iPhone shows a transparent corner as black')
})

test('the mark fills a home screen icon as other apps fill theirs, not a small word in the middle', () => {
  // The owner's iPhone, 2026-12-13: at 45% of the width the mark looked small beside the apps around it.
  const m = JSON.parse(read('manifest.webmanifest').toString())
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8')
  const touch = html.match(/rel="apple-touch-icon" href="([^"]+)"/)![1]!
  for (const src of [touch, ...(m.icons as Array<{ src: string }>).map((i) => i.src)]) {
    const png = PNG.sync.read(read(src))
    const xs: number[] = []
    for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) if (png.data[(y * png.width + x) * 4]! < 128) xs.push(x)
    const wide = (Math.max(...xs) - Math.min(...xs)) / png.width
    assert.ok(wide >= 0.65, `${src}: the mark spans ${Math.round(wide * 100)}% of the width`)
  }
})

test('who is shown what: iPhone and iPad by hand, Android by its own dialog, and never inside another app', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
  const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
  assert.equal(platform(iphone, 5, 'iPhone', false), 'ios')
  assert.equal(platform(mac, 5, 'MacIntel', false), 'ios', 'an iPad calls itself a Mac; its touch screen gives it away')
  assert.equal(platform(mac, 0, 'MacIntel', false), 'other')
  assert.equal(platform(android, 5, 'Linux armv81', true), 'android')
  assert.equal(platform(android, 5, 'Linux aarch64', true), 'android')
  assert.equal(platform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0.0.0', 0, 'Win32', true), 'other')
  // A laptop imitating a phone in Chrome's device view (seen on the owner's laptop): the user agent and touch
  // change, the platform does not.
  assert.equal(platform(android, 5, 'Linux x86_64', true), 'other', 'Linux laptop as a Pixel')
  assert.equal(platform(android, 5, 'Win32', true), 'other', 'Windows laptop as a Pixel')
  assert.equal(platform(android, 5, 'MacIntel', true), 'other', 'Mac as a Pixel')
  assert.equal(platform(iphone, 5, 'Linux x86_64', true), 'other', 'Linux laptop as an iPhone')
  assert.equal(platform(iphone, 5, 'Win32', true), 'other', 'Windows laptop as an iPhone')
  assert.equal(platform(iphone, 5, 'MacIntel', true), 'other', "Mac as an iPhone: its Chrome has userAgentData, an iPhone's browsers do not")
  assert.equal(platform(mac, 5, 'MacIntel', true), 'other', 'Mac as an iPad')
  // Links tapped in a chat open inside that app, where the home screen cannot be reached.
  assert.equal(insideAnotherApp(`${iphone} WhatsApp/2.25.1`), true)
  assert.equal(insideAnotherApp(`${iphone} Instagram 300.0`), true)
  assert.equal(insideAnotherApp('Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 Chrome/142.0.0.0 Mobile Safari/537.36'), true)
  assert.equal(insideAnotherApp(iphone), false)
  assert.equal(insideAnotherApp(android), false)
})

test('the iPhone guide is a real recording, with the steps in words for the person\'s own browser', () => {
  const base = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'
  assert.equal(browser(`${base} Version/26.1 Mobile/15E148 Safari/604.1`, 5), 'safari26')
  assert.equal(browser(`${base} Version/18.5 Mobile/15E148 Safari/604.1`, 5), 'safari')
  assert.equal(browser(`${base} CriOS/142.0.7444.59 Mobile/15E148 Safari/604.1`, 5), 'chrome-ios')
  assert.equal(browser(`${base} FxiOS/144.0 Mobile/15E148 Safari/605.1.15`, 5), 'other-ios')
  // Safari on iOS 26 hides Share behind a menu button, and the list behind View More; older Safari has Share in the bottom bar.
  assert.equal(stepsFor('safari26').length, 5)
  assert.match(stepsFor('safari26')[2]!.text, /View More, then scroll down and tap Add to Home Screen/)
  // The button is three lines inside the address bar itself (the owner's iPhone, December 2026), not three dots beside it.
  assert.match(stepsFor('safari26')[0]!.text, /menu button \(three lines\) in the address bar/)
  assert.doesNotMatch(stepsFor('safari26').map((s) => s.text).join(' '), /three dots/)
  assert.match(stepsFor('safari26')[3]!.text, /Leave "Open as Web App" on/)
  assert.equal(stepsFor('safari').length, 4)
  assert.match(stepsFor('safari')[0]!.text, /Share, in the middle of the bar at the bottom/)
  assert.match(stepsFor('chrome-ios')[0]!.text, /Share, at the end of the address bar/)
  // Every flow ends on the home screen, and the thing to tap is named in the words of each step.
  for (const b of ['safari26', 'safari', 'chrome-ios', 'other-ios'] as const) {
    const steps = stepsFor(b)
    assert.match(steps.at(-1)!.text, /on your Home Screen/, b)
    for (const s of steps) if (s.strong) assert.ok(s.text.includes(s.strong), `${b}: "${s.strong}" is in "${s.text}"`)
    assert.ok(steps.some((s) => /Add to Home [Ss]creen/.test(s.text)), b)
  }
  // The recording is of Safari on a newer iPhone: anyone else is told so, and has the steps for their own browser.
  assert.equal(demoNote('safari26'), undefined)
  for (const b of ['safari', 'chrome-ios', 'other-ios'] as const) assert.match(demoNote(b)!, /follow the steps below/, b)
  // The list follows the recording: its five steps are Safari's five lines; other browsers reach Share in one
  // tap, so the recording's first two steps are their first line. Every line can be reached from the recording.
  assert.equal(DEMO.steps.length, stepsFor('safari26').length)
  assert.deepEqual(DEMO.steps.map((_, i) => listStepFor('safari26', i)), [0, 1, 2, 3, 4])
  assert.deepEqual(DEMO.steps.map((_, i) => listStepFor('chrome-ios', i)), [0, 0, 1, 2, 3])
  for (const b of ['safari26', 'safari', 'chrome-ios', 'other-ios'] as const) assert.deepEqual([...new Set(DEMO.steps.map((_, i) => listStepFor(b, i)))], stepsFor(b).map((_, i) => i), b)
  assert.deepEqual([0, 4.7, 4.8, 10, 17.3, 21.2, DEMO.seconds].map(videoStepAt), [0, 0, 1, 2, 3, 4, 4])
  assert.ok(DEMO.steps.every((t, i) => i === 0 || t > DEMO.steps[i - 1]!) && DEMO.steps.at(-1)! < DEMO.seconds)
  // The video and its first frame ship with the workspace, small enough to load on a phone's connection.
  const asset = (f: string) => new URL(`../web/src/assets/install/${f}`, import.meta.url)
  for (const f of ['iphone.mp4', 'iphone.jpg']) assert.ok(existsSync(asset(f)), f)
  // Imported by the page, not served from a fixed address: a fixed address kept showing a cached old cut.
  assert.ok(!existsSync(new URL('install/iphone.mp4', pub)))
  // An MP4 an iPhone can start before it has all of it: the index (moov) comes before the pictures (mdat).
  const mp4 = readFileSync(asset('iphone.mp4'))
  assert.ok(mp4.length < 1_200_000, 'the video is under 1.2 MB')
  assert.ok(mp4.indexOf('moov') > 0 && mp4.indexOf('moov') < mp4.indexOf('mdat'), 'made for streaming')
})

test('the option is on real phones, in the browser, and never inside the app or on a computer', () => {
  // The owner's rule (2026-12-01): shown whenever Impulse is open in a phone's browser, installed or not, since
  // neither phone can reliably say; hidden once it is open as the app; never on a laptop or desktop.
  for (const platform of ['ios', 'android'] as const) {
    assert.equal(shouldOffer({ done: false, platform }), true, platform)
    assert.equal(shouldOffer({ done: true, platform }), false, `${platform}, open as the app`)
  }
  assert.equal(shouldOffer({ done: false, platform: 'other' }), false, 'a computer, even one whose browser could install it')
  // Never in Samsung Internet (owner, 2026-12-08), after installing from it proved unreliable.
  const samsung = 'Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36'
  const chrome = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
  assert.equal(shouldOffer({ done: false, platform: 'android' }, samsung), false, 'Samsung Internet')
  assert.equal(shouldOffer({ done: false, platform: 'android' }, chrome), true, 'Chrome on the same phone')
})

test('Install on Android with no install dialog to show says why', () => {
  const chrome = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
  const samsung = 'Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36'
  // Chrome shows its dialog only while the app is not installed.
  assert.match(noDialogNote(chrome), /already installed on this phone/)
  assert.match(noDialogNote(samsung), /already installed on this phone/)
  assert.match(noDialogNote('Mozilla/5.0 (Android 15; Mobile; rv:144.0) Gecko/144.0 Firefox/144.0'), /open this page in Chrome/)
  assert.match(noDialogNote(`${chrome} WhatsApp/2.25.1`), /inside another app/)
  // Not a tap that silently does nothing: the toast always names what to do.
  assert.ok(insideAnotherApp(`${chrome} WhatsApp/2.25.1`))
})

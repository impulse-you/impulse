// Impulse on the home screen: what a phone needs to offer it as an app, and who is shown how to add it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { browser, insideAnotherApp, offerInMenu, openAppLink, platform, shouldOffer, shouldOfferOpen } from '../web/src/lib/install.ts'
import { AFTER_INSTALL, stepsFor, swipeTurn } from '../web/src/lib/install-steps.ts'

const pub = new URL('../web/public/', import.meta.url)
const read = (p: string) => readFileSync(new URL(p.replace(/^\//, ''), pub))

test('the manifest makes it an app: standalone, its own icons for every shape, and shortcuts', () => {
  const m = JSON.parse(read('manifest.webmanifest').toString())
  assert.deepEqual([m.name, m.short_name, m.display, m.start_url, m.scope, m.id], ['Impulse', 'Impulse', 'standalone', '/', '/', '/'])
  assert.deepEqual([m.background_color, m.theme_color], ['#fbfbfa', '#fbfbfa'], 'the splash screen and the status bar match the page')
  const icons = m.icons as Array<{ src: string; sizes: string; purpose: string; type: string }>
  assert.deepEqual(icons.map((i) => `${i.sizes} ${i.purpose}`).sort(), ['192x192 any', '192x192 maskable', '512x512 any', '512x512 maskable'])
  for (const i of icons) {
    const png = PNG.sync.read(read(i.src))
    assert.equal(`${png.width}x${png.height}`, i.sizes, i.src)
    if (i.purpose === 'maskable') {
      // Android cuts these to a circle or a rounded square: the corners must be background, not transparent,
      // and the mark must sit inside the middle of the image.
      const at = (x: number, y: number) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4)]
      assert.deepEqual(at(0, 0), [255, 255, 255, 255], `${i.src} is filled to the corner`)
      assert.deepEqual(at(png.width - 1, png.height - 1), [255, 255, 255, 255])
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
  for (const must of [/<link rel="manifest" href="\/manifest\.webmanifest"/, /name="apple-mobile-web-app-capable" content="yes"/, /name="mobile-web-app-capable" content="yes"/, /name="apple-mobile-web-app-title" content="Impulse"/, /name="apple-mobile-web-app-status-bar-style" content="default"/, /rel="apple-touch-icon" href="\/brand\/apple-touch-icon\.png"/, /viewport-fit=cover/]) assert.match(html, must)
  const touch = PNG.sync.read(read('brand/apple-touch-icon.png'))
  assert.equal(`${touch.width}x${touch.height}`, '180x180')
  assert.equal(touch.data[3], 255, 'an iPhone shows a transparent corner as black')
})

test('who is shown what: iPhone and iPad by hand, Android by its own dialog, and never inside another app', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
  const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
  assert.equal(platform(iphone, 5), 'ios')
  assert.equal(platform(mac, 5), 'ios', 'an iPad calls itself a Mac; its touch screen gives it away')
  assert.equal(platform(mac, 0), 'other')
  assert.equal(platform(android, 5), 'android')
  assert.equal(platform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0.0.0', 0), 'other')
  // Links tapped in a chat open inside that app, where the home screen cannot be reached.
  assert.equal(insideAnotherApp(`${iphone} WhatsApp/2.25.1`), true)
  assert.equal(insideAnotherApp(`${iphone} Instagram 300.0`), true)
  assert.equal(insideAnotherApp('Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 Chrome/142.0.0.0 Mobile Safari/537.36'), true)
  assert.equal(insideAnotherApp(iphone), false)
  assert.equal(insideAnotherApp(android), false)
})

test('the guided demo follows the person\'s own browser', () => {
  const base = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'
  assert.equal(browser(`${base} Version/26.1 Mobile/15E148 Safari/604.1`, 5), 'safari26')
  assert.equal(browser(`${base} Version/18.5 Mobile/15E148 Safari/604.1`, 5), 'safari')
  assert.equal(browser(`${base} CriOS/142.0.7444.59 Mobile/15E148 Safari/604.1`, 5), 'chrome-ios')
  assert.equal(browser(`${base} FxiOS/144.0 Mobile/15E148 Safari/605.1.15`, 5), 'other-ios')
  assert.equal(browser('Mozilla/5.0 (Android 15; Mobile; rv:144.0) Gecko/144.0 Firefox/144.0', 5), 'android')
  // Safari on iOS 26 hides Share behind a "more" button; older Safari has it in the bottom bar.
  assert.deepEqual(stepsFor('safari26').map((s) => s.scene), ['safari26', 'safari26-menu', 'sheet', 'confirm26', 'home'])
  // The button is three lines inside the address bar itself (the owner's iPhone, December 2026), not three dots beside it.
  assert.match(stepsFor('safari26')[0]!.text, /menu button \(three lines\) in the address bar/)
  assert.doesNotMatch(stepsFor('safari26').map((s) => s.text).join(' '), /three dots/)
  assert.match(stepsFor('safari26')[3]!.text, /Leave "Open as Web App" on/)
  assert.deepEqual(stepsFor('safari').map((s) => s.scene), ['safari', 'sheet', 'confirm', 'home'])
  assert.match(stepsFor('safari')[0]!.text, /Share, in the middle of the bar at the bottom/)
  assert.match(stepsFor('chrome-ios')[0]!.text, /Share, at the end of the address bar/)
  assert.deepEqual(stepsFor('android').map((s) => s.scene), ['android-bar', 'android-menu', 'android-confirm', 'home'])
  // Every flow ends on the home screen, and the thing to tap is named in the words of each step.
  for (const b of ['safari26', 'safari', 'chrome-ios', 'other-ios', 'android'] as const) {
    const steps = stepsFor(b)
    assert.equal(steps.at(-1)!.scene, 'home', b)
    for (const s of steps) if (s.strong) assert.ok(s.text.includes(s.strong), `${b}: "${s.strong}" is in "${s.text}"`)
    assert.ok(steps.some((s) => /Add to Home [Ss]creen/.test(s.text)), b)
  }
})

test('after Android installs it, the person is shown how to bring the icon to the home screen', () => {
  // Where a new app's icon lands is the phone's choice: on many it is only the list of all apps.
  assert.deepEqual(AFTER_INSTALL.map((s) => s.scene), ['drawer', 'drag', 'home'])
  assert.match(AFTER_INSTALL[0]!.text, /Impulse is installed\. Open your list of apps and find it/)
  assert.match(AFTER_INSTALL[1]!.text, /Press and hold Impulse, then drag it onto your Home screen/)
  for (const s of AFTER_INSTALL) if (s.strong) assert.ok(s.text.includes(s.strong))
})

test('the option comes back when the app is removed: what the device says beats what was remembered', () => {
  const android = { done: false, canPrompt: false, platform: 'android' as const }
  const iphone = { done: false, canPrompt: false, platform: 'ios' as const }
  // Seen live: installed on Android, uninstalled, and the option never returned, because the account
  // remembered it as added. The browser offering to install it again is proof that it is gone.
  assert.equal(shouldOffer({ ...android, canPrompt: true }, true), true)
  // Chrome on Android can also say outright whether it is installed here.
  assert.equal(shouldOffer({ ...android, installedHere: false }, true), true)
  assert.equal(shouldOffer({ ...android, installedHere: true }, false), false, 'installed, though opened in the browser')
  // An iPhone cannot tell either way: only there does what the account remembers decide.
  assert.equal(shouldOffer(iphone, true), false)
  assert.equal(shouldOffer(iphone, false), true)
  assert.equal(shouldOffer(iphone, undefined), true)
  // Running as the app: never. A computer: only when its browser can install it.
  assert.equal(shouldOffer({ ...android, done: true, canPrompt: true }, false), false)
  assert.equal(shouldOffer({ done: false, canPrompt: false, platform: 'other' }, false), false)
  assert.equal(shouldOffer({ done: false, canPrompt: true, platform: 'other' }, true), true)
  // The account menu keeps a way back on any phone (someone who removed it from an iPhone, or has a second phone).
  assert.equal(offerInMenu(iphone), true)
  assert.equal(offerInMenu({ ...iphone, done: true }), false)
  assert.equal(offerInMenu({ ...android, installedHere: true }), false)
  assert.equal(offerInMenu({ done: false, canPrompt: false, platform: 'other' }), false)
  // Chrome on Android can only answer because the manifest names itself.
  const m = JSON.parse(read('manifest.webmanifest').toString())
  assert.deepEqual(m.related_applications, [{ platform: 'webapp', url: 'https://app.impulse.you/manifest.webmanifest' }])
  assert.equal(m.prefer_related_applications, false)
})

test('a swipe across the demo turns the step; a scroll does not', () => {
  assert.equal(swipeTurn(-80, 6), 1, 'left: the next step')
  assert.equal(swipeTurn(90, -10), -1, 'right: the one before')
  assert.equal(swipeTurn(-30, 0), 0, 'too short to mean it')
  assert.equal(swipeTurn(-60, 70), 0, 'mostly up and down: the popup scrolls')
  assert.equal(swipeTurn(0, 0), 0)
})

test('"Open Impulse" after an Android install asks the phone for the app, and falls back to the page', () => {
  const link = openAppLink('https://app.impulse.you')
  // An ordinary link to our own pages stays in the browser; an intent link is handed to whatever app takes that address.
  assert.equal(link, 'intent://app.impulse.you/settings#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;S.browser_fallback_url=https%3A%2F%2Fapp.impulse.you%2Fsettings;end')
  assert.match(openAppLink('http://localhost:3100', '/vault'), /^intent:\/\/localhost:3100\/vault#Intent;scheme=http;/)
})

test('in the browser on a phone that has the app, "Open" takes the place of "Add" (Android only)', () => {
  const android = { done: false, canPrompt: false, platform: 'android' as const }
  // Chrome on Android says the app is installed: offer to open it, and do not offer to add it.
  assert.equal(shouldOfferOpen({ ...android, installedHere: true }), true)
  assert.equal(shouldOffer({ ...android, installedHere: true }, true), false)
  // Not installed, or not known: nothing to open.
  assert.equal(shouldOfferOpen({ ...android, installedHere: false }), false)
  assert.equal(shouldOfferOpen(android), false)
  // Already running as the app: nothing to open either.
  assert.equal(shouldOfferOpen({ ...android, done: true, installedHere: true }), false)
  // An iPhone cannot say whether it was added, and a page cannot open a home-screen app there.
  assert.equal(shouldOfferOpen({ done: false, platform: 'ios' }), false)
  assert.equal(shouldOfferOpen({ done: false, platform: 'ios', installedHere: true }), false)
})

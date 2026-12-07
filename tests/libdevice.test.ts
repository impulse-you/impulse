// Which device Chat is on, and what that changes: lib/install.ts (which phone this really is, the installed app,
// the browser's install offer), lib/habits.ts (iPhone, Android or a computer's habits), lib/haptics.ts (the tick
// under the finger) and lib/install-steps.ts (Add to Home Screen, step by step).
//
// habits() keeps its first answer for the life of the page, so this file is an iPhone throughout: its navigator is in
// place before anything asks. tests/libdevice-android.test.ts and tests/libdevice-computer.test.ts are the others.
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { El, as, clock, ev, media, put, settle, win } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'
import { DEVICES, UA, nav } from './helpers/devices.ts'

after(put({ navigator: DEVICES.iphone }))
const install = await import('../web/src/lib/install.ts')
const { platform, browser, insideAnotherApp, noDialogNote, afterSignIn, shouldOffer } = await import('../web/src/lib/install.ts')
const { DEMO, demoNote, listStepFor, stepsFor, videoStepAt } = await import('../web/src/lib/install-steps.ts')

test('which phone this really is: an iPhone or iPad, an Android phone, or not a phone', () => {
  const p = (d: ReturnType<typeof nav>) => platform(d.userAgent, d.maxTouchPoints, d.platform, 'userAgentData' in d)
  assert.equal(p(DEVICES.iphone), 'ios')
  assert.equal(p(DEVICES.ipad), 'ios', 'an iPad says it is a Mac, and is told apart by its touch screen')
  assert.equal(p(DEVICES.android), 'android')
  assert.equal(p(nav(UA.android, 'armv8l')), 'android')
  // A computer is never a phone, even imitating one (Chrome's device view keeps the computer's chip).
  assert.equal(p(DEVICES.mac), 'other')
  assert.equal(p(DEVICES.macChromeAsIpad), 'other')
  assert.equal(p(nav(UA.iphone, 'MacIntel', 5, { userAgentData: {} })), 'other')
  assert.equal(p(nav(UA.iphone, 'Win32')), 'other')
  assert.equal(p(DEVICES.devtoolsAndroid), 'other')
  assert.equal(p(nav(UA.android, 'Win32')), 'other')
  assert.equal(p(nav(UA.android, 'MacIntel')), 'other')
  assert.equal(p(nav(UA.android, 'Linux i686')), 'other')
  assert.equal(p(DEVICES.windows), 'other')
})

test('an iPhone has an iPhone’s habits, kept for the life of the page', async (t) => {
  const { habits } = await import('../web/src/lib/habits.ts')
  assert.equal(habits(), 'ios')
  t.after(put({ navigator: DEVICES.windows }))
  assert.equal(habits(), 'ios', 'the first answer stands')
})

test('which iPhone browser’s steps to show, and when the page is inside another app', () => {
  assert.equal(browser(UA.chromeIos), 'chrome-ios')
  assert.equal(browser(UA.firefoxIos), 'other-ios')
  assert.equal(browser(UA.iphone.replace('Safari/604.1', 'EdgiOS/131.0 Safari/604.1')), 'other-ios')
  assert.equal(browser(UA.iphone26), 'safari26')
  assert.equal(browser(UA.iphone), 'safari', 'the system version stopped at 18; Safari’s own is read')
  assert.equal(browser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)'), 'safari')
  assert.equal(insideAnotherApp(UA.whatsapp), true)
  assert.equal(insideAnotherApp(`${UA.iphone} Instagram 357.0.0`), true)
  assert.equal(insideAnotherApp(`${UA.iphone} [FBAN/FBIOS;FBAV/490.0]`), true)
  assert.equal(insideAnotherApp(`${UA.iphone} GSA/345.0`), true)
  assert.equal(insideAnotherApp(UA.android.replace('Pixel 8)', 'Pixel 8; wv)')), true, 'an Android web view')
  assert.equal(insideAnotherApp(UA.android), false)
  assert.equal(insideAnotherApp(UA.iphone), false)
})

test('Install with no dialog to show says why, by browser', () => {
  assert.match(noDialogNote(UA.whatsapp), /inside another app/)
  assert.match(noDialogNote(UA.android), /already installed/)
  assert.match(noDialogNote(UA.samsung), /Add page to, then Home screen/, 'Samsung Internet says Chrome too, but is never assumed installed')
  assert.match(noDialogNote(UA.firefoxAndroid), /open this page in Chrome/)
  assert.match(noDialogNote(UA.operaAndroid), /open this page in Chrome/)
  assert.match(noDialogNote(UA.android, true), /inside another app/)
})

test('the install offer is for a phone’s browser only; never a computer, never the app itself', () => {
  assert.equal(shouldOffer({ done: false, platform: 'ios' }), true)
  assert.equal(shouldOffer({ done: false, platform: 'android' }), true)
  assert.equal(shouldOffer({ done: true, platform: 'ios' }), false)
  assert.equal(shouldOffer({ done: false, platform: 'other' }), false)
})

test('after signing in: only a page of this site, and a chat only in the installed app (a group’s invite anywhere)', () => {
  for (const away of [undefined, '', 'https://evil.example/', '//evil.example/x', '/\\evil.example', 'chat']) assert.equal(afterSignIn(away, false), '/', String(away))
  assert.equal(afterSignIn('/settings', false), '/settings')
  for (const chat of ['/chat', '/chats', '/chat/abc', '/chats?archived=1', '/chat?x=1']) {
    assert.equal(afterSignIn(chat, false), '/', `${chat} in a browser`)
    assert.equal(afterSignIn(chat, true), chat, `${chat} in the app`)
  }
  assert.equal(afterSignIn('/chat/join/abc', false), '/chat/join/abc')
  assert.equal(afterSignIn('/chatter', false), '/chatter', 'not a chat page')
})

/** A browser window with its standalone flag, for the parts that read the page itself. */
function device(t: TestContext, d: Record<string, unknown>, standalone = false) {
  const flags: Record<string, boolean> = { '(display-mode: standalone)': standalone }
  const mm = media(flags)
  const w = win({ matchMedia: mm })
  t.after(put({ window: w, navigator: d, matchMedia: mm }))
  return { w, flags, mm }
}

test('open from the home screen, by either signal; Chat in the app or on a computer, never a phone’s browser', async (t) => {
  const d = device(t, DEVICES.iphone)
  assert.equal(install.runningAsApp(), false)
  assert.equal(install.canChat(), false)
  assert.equal(install.afterSignIn('/chat/abc'), '/')
  d.flags['(display-mode: standalone)'] = true
  assert.equal(install.runningAsApp(), true)
  assert.equal(install.canChat(), true)
  assert.equal(install.afterSignIn('/chat/abc'), '/chat/abc')
  d.flags['(display-mode: standalone)'] = false
  put({ navigator: { ...DEVICES.iphone, standalone: true } })
  assert.equal(install.runningAsApp(), true, 'an older iPhone says so on navigator')
  put({ navigator: DEVICES.windows })
  assert.equal(install.canChat(), true, 'a computer’s browser')
})

test('the browser’s install offer is kept for the button, used once, and the screen follows it', async (t) => {
  const d = device(t, DEVICES.android)
  install.watchInstall()
  const h = mount(() => install.useInstall())
  assert.deepEqual(h.result, { done: false, platform: 'android', canPrompt: false, inApp: false })
  const before = h.result
  h.redraw()
  assert.equal(h.result, before, 'the same answer while nothing changed')
  assert.equal(await install.askToInstall(), false, 'no offer yet')

  let prompted = 0
  const offer = (outcome: 'accepted' | 'dismissed') => ev('beforeinstallprompt', { prompt: async () => void prompted++, userChoice: Promise.resolve({ outcome }) })
  const first = offer('accepted')
  d.w.dispatchEvent(first)
  assert.equal(first.defaultPrevented, true, 'the browser’s own banner is held back')
  await settle()
  assert.equal(h.result.canPrompt, true)
  assert.equal(await install.askToInstall(), true)
  assert.equal(prompted, 1)
  await settle()
  assert.equal(h.result.canPrompt, false, 'one use per offer')
  assert.equal(await install.askToInstall(), false)

  d.w.dispatchEvent(offer('dismissed'))
  assert.equal(await install.askToInstall(), false, 'turned down')
  d.w.dispatchEvent(offer('accepted'))
  d.w.dispatchEvent(new Event('appinstalled'))
  await settle()
  assert.equal(h.result.canPrompt, false, 'installed: the offer is gone')

  d.flags['(display-mode: standalone)'] = true
  d.mm('(display-mode: standalone)').dispatchEvent(new Event('change'))
  await settle()
  assert.equal(h.result.done, true, 'opened as the app')
  h.unmount()
})

test('a tap on Install reaches whatever shows the dialogs, until it stops listening', async () => {
  let asked = 0
  const stop = install.onInstallRequest(() => asked++)
  install.requestInstall()
  assert.equal(asked, 1)
  stop()
  install.requestInstall()
  assert.equal(asked, 1)
})

test('Add to Home Screen, in the words of the person’s own iPhone browser, in step with the recording', () => {
  const s26 = stepsFor('safari26')
  assert.equal(s26.length, DEMO.steps.length, 'one line for each step of the recording')
  assert.match(s26[0]!.text, /menu button/)
  assert.equal(s26.at(-1)!.text, 'Impulse is on your Home Screen. Open it from there.')
  assert.match(stepsFor('safari')[0]!.text, /middle of the bar/)
  assert.match(stepsFor('chrome-ios')[0]!.text, /end of the address bar/)
  assert.match(stepsFor('other-ios')[0]!.text, /browser's menu/)
  for (const b of ['safari', 'chrome-ios', 'other-ios'] as const) {
    const s = stepsFor(b)
    assert.equal(s.length, 4)
    assert.deepEqual(s.slice(1).map((x) => x.strong), ['Add to Home Screen', 'Add', undefined])
    assert.ok(s.every((x) => !x.strong || x.text.includes(x.strong)), 'what is shown strongly is in the words')
    assert.equal(listStepFor(b, 0), 0)
    assert.equal(listStepFor(b, 1), 0, 'the recording’s first two steps are their first')
    assert.equal(listStepFor(b, 4), 3)
    assert.match(demoNote(b)!, /Safari on a newer iPhone/)
  }
  assert.equal(listStepFor('safari26', 3), 3)
  assert.equal(demoNote('safari26'), undefined)
  assert.equal(videoStepAt(0), 0)
  assert.equal(videoStepAt(4.74), 0)
  assert.equal(videoStepAt(4.75), 1, 'a twentieth of a second early, so a paused frame is on its step')
  assert.equal(videoStepAt(17.3), 3)
  assert.equal(videoStepAt(DEMO.seconds), 4)
})

// ---- haptics ----------------------------------------------------------------------------------------------------

/** A page for hapticTap: elements are El, and the computed styles are what each test says. */
function page(t: TestContext, after: { content: string; position: string; top: string } = { content: 'none', position: 'static', top: 'auto' }, position = 'static') {
  t.after(
    put({
      window: win(),
      document: { createElement: (tag: string) => new El(tag) },
      getComputedStyle: (_el: unknown, pseudo?: string) => (pseudo === '::after' ? after : { position }),
    }),
  )
}
const labelOf = (b: El) => b.children.filter((c) => c.hasAttribute('data-haptic'))

test('hapticTap on an iPhone: one see-through label over the button, wired to a hidden switch, however often called', async (t) => {
  t.after(put({ navigator: DEVICES.iphone }))
  const { hapticTap } = await import('../web/src/lib/haptics.ts')
  page(t)
  const button = new El('button')
  hapticTap(as(button))
  hapticTap(as(button))
  const labels = labelOf(button)
  assert.equal(labels.length, 1, 'added once per element')
  const label = labels[0]!
  assert.equal(label.tagName, 'LABEL')
  assert.equal(label.getAttribute('aria-hidden'), 'true')
  assert.equal(label.style.position, 'absolute')
  assert.equal(label.style.inset, '0')
  assert.equal(label.style.zIndex, undefined, 'not raised over the button’s own contents')
  assert.equal(label.style['-webkit-tap-highlight-color'], 'transparent')
  const sw = label.children[0]!
  assert.deepEqual([sw.tagName, sw.type, sw.hasAttribute('switch'), sw.tabIndex, sw.style.visibility], ['INPUT', 'checkbox', true, -1, 'hidden'])
  assert.equal(button.style.position, 'relative', 'a static button holds the label')
  // The label passes its click to the switch; that copy goes no further.
  const copy = ev('click')
  sw.dispatchEvent(copy)
  assert.equal(copy.cancelBubble, true)
  hapticTap(null)
  hapticTap(undefined)
})

test('hapticTap raises the label only for a button whose ::after hit area reaches above it', async (t) => {
  t.after(put({ navigator: DEVICES.iphone }))
  const { hapticTap } = await import('../web/src/lib/haptics.ts')
  const labelFor = (after: { content: string; position: string; top: string }, position = 'static') => {
    page(t, after, position)
    const b = new El('button')
    hapticTap(as(b))
    return { label: labelOf(b)[0]!, b }
  }
  const raised = labelFor({ content: '""', position: 'absolute', top: '-12px' })
  assert.equal(raised.label.style.inset, '-12px', 'as far out as the hit area')
  assert.equal(raised.label.style.zIndex, '1')
  for (const after of [
    { content: 'none', position: 'absolute', top: '-12px' },
    { content: '""', position: 'relative', top: '-12px' },
    { content: '""', position: 'absolute', top: '4px' },
    { content: '""', position: 'absolute', top: '0px' },
  ]) {
    const { label } = labelFor(after)
    assert.equal(label.style.inset, '0', JSON.stringify(after))
    assert.equal(label.style.zIndex, undefined, JSON.stringify(after))
  }
  const placed = labelFor({ content: 'none', position: 'static', top: 'auto' }, 'absolute')
  assert.equal(placed.b.style.position, undefined, 'a button already placed keeps its own position')
})

test('hapticTap does nothing with no page, or no navigator', async (t) => {
  const { hapticTap } = await import('../web/src/lib/haptics.ts')
  const b = new El('button')
  const undo = put({ window: undefined })
  hapticTap(as(b))
  undo()
  t.after(put({ navigator: undefined }))
  page(t)
  hapticTap(as(b))
  assert.deepEqual(b.children, [])
})

test('tick vibrates only where navigator.vibrate exists, and a refusal is quiet', async (t) => {
  const { tick, tickAtLift } = await import('../web/src/lib/haptics.ts')
  const buzzed: number[] = []
  t.after(put({ navigator: { ...DEVICES.android, vibrate: (ms: number) => (buzzed.push(ms), true) } }))
  tick()
  tick(20)
  tickAtLift(10, 20, 30)
  tickAtLift(10, 20)
  assert.deepEqual(buzzed, [12, 20, 30, 12])
  put({ navigator: DEVICES.iphone })
  assert.doesNotThrow(() => tick())
  put({ navigator: undefined })
  assert.doesNotThrow(() => tick())
  put({
    navigator: {
      vibrate: () => {
        throw new Error('not allowed')
      },
    },
  })
  assert.doesNotThrow(() => tick())
  assert.deepEqual(buzzed, [12, 20, 30, 12])
})

test('the mic’s sliding switch turns on once the finger has gone `left` px left or `up` px up, after 230 ms, once', async (t) => {
  const { slideSwitchFollow, slideSwitchPlace, slideSwitchRest } = await import('../web/src/lib/haptics.ts')
  const time = clock(t)
  t.after(put({ window: win() }))
  const sw = new El('input') as El & { checked: boolean; dataset: Record<string, string> }
  sw.checked = true
  slideSwitchPlace(as(sw), 200, 300, { left: 30, up: 40 })
  assert.equal(sw.checked, false)
  // Its turning point is the nearest point to the finger on the line through 30 px left and 40 px up: 24 px away.
  assert.equal(Number(sw.dataset.slideD), 24)
  assert.equal(sw.style.width, '88px')
  assert.equal(sw.style.height, '120px')
  assert.equal(sw.style.left, `${200 - 19.2 - 44}px`)
  assert.equal(sw.style.top, `${300 - 14.4 - 60}px`)
  assert.equal(sw.style.transform, `rotate(${(Math.atan2(-0.6, -0.8) * 180) / Math.PI}deg)`)
  assert.equal(sw.style.position, 'fixed')
  time.tick(229)
  slideSwitchFollow(as(sw), 100, 300)
  assert.equal(sw.dataset.slideOn, '', 'too soon: WebKit follows the switch only from 200 ms')
  time.tick(1)
  slideSwitchFollow(as(sw), 171, 300)
  assert.equal(sw.dataset.slideOn, '', '29 px left is not yet there')
  slideSwitchFollow(as(sw), 170, 300)
  assert.equal(sw.dataset.slideOn, '1')
  const left = parseFloat(sw.style.left)
  assert.equal(left, 200 - 19.2 - 44 + 1600, 'moved far back along its line, so it cannot turn off and on again')
  slideSwitchFollow(as(sw), 100, 200)
  assert.equal(parseFloat(sw.style.left), left, 'once only')
  // Straight up works as well as straight left.
  slideSwitchPlace(as(sw), 200, 300, { left: 30, up: 40 })
  time.tick(300)
  slideSwitchFollow(as(sw), 200, 261)
  assert.equal(sw.dataset.slideOn, '')
  slideSwitchFollow(as(sw), 200, 260)
  assert.equal(sw.dataset.slideOn, '1')
  // A switch never placed is left alone.
  const bare = new El('input')
  slideSwitchFollow(as(bare), 0, 0)
  assert.deepEqual(bare.dataset, {})
  // At rest: back where the page puts it, and off once the phone has had its tick.
  sw.checked = true
  slideSwitchRest(as(sw))
  assert.deepEqual([sw.style.position, sw.style.left, sw.style.transform, sw.style.zIndex], ['', '', '', ''])
  assert.equal(sw.checked, true)
  time.tick(0)
  assert.equal(sw.checked, false)
})

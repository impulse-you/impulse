// lib/back.ts: Back as a phone means it. Overlays are history entries, each step in the history waits for the one
// before, and the slide between the list and a chat stays out of the way of the phone's own edge swipes.
//
// The history here is a stand-in that records what is asked of it and never moves by itself: a step back the page
// asks for happens only when the test delivers its popstate, as a browser delivers it later. So "one step at a
// time" is something the page has to do, not something the stand-in does for it. back.ts listens on the first
// window and router it meets, so the whole file shares one of each.
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { clock, finger, media, noStorage, put, settle, storage, touch, win, lib } from './helpers/browser.ts'
import { mount, setRouter } from './helpers/hooks.ts'

const back = await lib('back')

interface Entry { href: string; pathname: string; state: Record<string, unknown> }
const log: string[] = []
let entries: Entry[] = []
let at = 0
const subs: Array<(e: { action: { type: string; index?: number } }) => void> = []
const page = (pathname: string, state: Record<string, unknown> = {}): Entry => ({ href: pathname, pathname, state })
const router = {
  history: {
    subscribe: (f: (typeof subs)[number]) => (subs.push(f), () => {}),
    get location() {
      return entries[at]!
    },
    push(href: string, state: Record<string, unknown>) {
      log.push(`push ${href}`)
      entries = [...entries.slice(0, at + 1), { href, pathname: href, state }]
      at++
    },
    back: () => void log.push('back'),
  },
}
setRouter(router)
const w = win({
  history: {
    get state() {
      return entries[at]!.state
    },
    back: () => void log.push('window back'),
    forward: () => void log.push('window forward'),
  },
})
const screen: Record<string, boolean> = { '(max-width: 639px)': true }
let frames: Array<() => void> = []
after(put({ window: w, matchMedia: media(screen), requestAnimationFrame: (f: () => void) => frames.push(f) }))
beforeEach(() => {
  log.length = 0
  entries = [page('/chat')]
  at = 0
  frames = []
  screen['(max-width: 639px)'] = true
})

/** The history moving one entry, as the browser reports it: TanStack's listener first, then popstate. */
function pop(type: 'BACK' | 'FORWARD' | 'GO' = 'BACK', index?: number): void {
  at = Math.max(0, Math.min(entries.length - 1, at + (type === 'FORWARD' || (index ?? -1) > 0 ? 1 : -1)))
  for (const s of subs) s({ action: { type, index } })
  w.dispatchEvent(new Event('popstate'))
}
const frame = () => {
  const now = frames
  frames = []
  for (const f of now) f()
}

/** Something open over the chat (a menu, a sheet): closed by Back through `onClose`, or closed another way by `shut`. */
function overlay() {
  let open = true
  let closed = 0
  const h = mount(() =>
    back.useBackClose(open, () => {
      closed++
      open = false
      h.redraw()
    }),
  )
  return {
    shut() {
      open = false
      h.redraw()
    },
    get closed() {
      return closed
    },
  }
}

test('an overlay is one history entry: Back closes it and goes no further', async () => {
  const o = overlay()
  await settle()
  assert.deepEqual(log, ['push /chat'])
  assert.equal(entries[at]!.state.overlay, true, 'its entry is marked as an overlay')
  pop()
  await settle()
  assert.equal(o.closed, 1)
  assert.deepEqual(log, ['push /chat'], 'closed by Back, it takes no second step back')
})

test('an overlay closed another way takes exactly its own entry back, and that step closes nothing else', async () => {
  const under = overlay()
  const top = overlay()
  await settle()
  log.length = 0
  top.shut()
  await settle()
  assert.deepEqual(log, ['back'], 'one step back')
  pop()
  await settle()
  assert.deepEqual([under.closed, top.closed], [0, 0], 'the step the page took is not the person pressing Back')
  pop()
  await settle()
  assert.deepEqual([under.closed, top.closed], [1, 0], 'the next Back closes the one beneath')
  assert.deepEqual(log, ['back'])
})

test('Back closes the newest of several, and closing one never closes another', async () => {
  const a = overlay()
  const b = overlay()
  const c = overlay()
  await settle()
  pop()
  await settle()
  assert.deepEqual([a.closed, b.closed, c.closed], [0, 0, 1])
  log.length = 0
  a.shut()
  await settle()
  assert.deepEqual(log, ['back'])
  pop()
  await settle()
  assert.deepEqual([a.closed, b.closed, c.closed], [0, 0, 1])
  pop()
  await settle()
  assert.deepEqual([a.closed, b.closed, c.closed], [0, 1, 1])
})

test('history steps never overlap: a new entry, or a second step back, waits for the step under way', async () => {
  const a = overlay()
  await settle()
  log.length = 0
  // One closes while another opens in the same moment.
  a.shut()
  const b = overlay()
  await settle()
  assert.deepEqual(log, ['back'], 'the new entry is not made while the step back is under way')
  pop()
  await settle()
  assert.deepEqual(log, ['back', 'push /chat'])
  // Two close in the same moment: the second step back is asked for once the first has happened.
  const c = overlay()
  await settle()
  log.length = 0
  b.shut()
  c.shut()
  await settle()
  assert.deepEqual(log, ['back'])
  pop()
  await settle()
  assert.deepEqual(log, ['back', 'back'])
  pop()
  await settle()
  assert.deepEqual(log, ['back', 'back'])
})

test('a step the browser never reports frees the queue after half a second, and the next Back still closes', async (t) => {
  const time = clock(t)
  const a = overlay()
  const b = overlay()
  await settle()
  log.length = 0
  b.shut()
  const c = overlay()
  await settle()
  time.tick(499)
  await settle()
  assert.deepEqual(log, ['back'], 'still waiting for the step to be reported')
  time.tick(1)
  await settle()
  assert.deepEqual(log, ['back', 'push /chat'], 'given up on after 500 ms')
  pop()
  await settle()
  assert.equal(c.closed, 1, 'the person’s Back is not swallowed as the step that never came')
  pop()
  await settle()
  assert.equal(a.closed, 1)
})

test('an overlay closed before its entry was made leaves the history alone', async () => {
  const o = overlay()
  o.shut()
  await settle()
  assert.deepEqual(log, [])
  assert.equal(o.closed, 0)
})

test('an overlay closed because the person went to another page takes no step back', async () => {
  const o = overlay()
  await settle()
  log.length = 0
  entries.push(page('/starred'))
  at++
  o.shut()
  await settle()
  assert.deepEqual(log, [])
})

test('afterHistory runs only once the steps already asked for are done', async () => {
  const o = overlay()
  await settle()
  o.shut()
  let ran = 0
  back.afterHistory(() => ran++)
  await settle()
  assert.equal(ran, 0, 'the step back has not happened yet')
  pop()
  await settle()
  assert.equal(ran, 1)
  back.afterHistory(() => ran++)
  await settle()
  assert.equal(ran, 2, 'with nothing under way, straight after')
})

test('a new build is loaded from the list under the chat, which the new page opens again, so no second list is put beneath', async (t) => {
  const reloads: string[] = []
  const loc = (pathname: string) => ({ pathname, search: '?x=1', hash: '', reload: () => void reloads.push(entries[at]!.pathname) })
  const session = storage()
  t.after(put({ sessionStorage: session }))
  t.after(() => void delete (w as { location?: unknown }).location)
  // A chat opened from the list: the step back is taken first, and the page loaded once it has happened.
  entries = [page('/chats'), page('/chat')]
  at = 1
  Object.assign(w, { location: loc('/chat') })
  back.noteNav('/chats', '/chat')
  back.reloadOverList(true)
  await settle()
  assert.deepEqual(log, ['window back'])
  assert.deepEqual(reloads, [], 'not before the step back')
  assert.equal(session.getItem('impulse:reopen'), '/chat?x=1', 'the chat to open again over the list')
  pop()
  await settle()
  assert.deepEqual(reloads, ['/chats'])
  // Loaded where it is: where the app puts no list under a chat (Android), with nothing of the app's beneath, with a
  // panel open over the chat, away from a chat, or with storage refused.
  const inPlace = async (setup: () => void, listGoesBeneath = true) => {
    log.length = 0
    reloads.length = 0
    session.clear()
    entries = [page('/chats'), page('/chat')]
    at = 1
    Object.assign(w, { location: loc('/chat') })
    back.noteNav('/chats', '/chat')
    setup()
    back.reloadOverList(listGoesBeneath)
    await settle()
    return log.length === 0 && reloads.length === 1 && session.getItem('impulse:reopen') === null
  }
  assert.ok(await inPlace(() => {}, false), 'Android')
  assert.ok(await inPlace(() => back.noteNav(undefined, '/chat')), 'opened straight on the chat')
  assert.ok(await inPlace(() => void (entries[1] = page('/chat', { overlay: true }))), 'a panel over the chat')
  assert.ok(await inPlace(() => Object.assign(w, { location: loc('/settings') })), 'Settings')
  const off = put({ sessionStorage: noStorage() })
  assert.ok(await inPlace(() => {}), 'storage refused')
  off()
})

test('handOff opens the next screen after the close’s step back, and then only after two frames', async (t) => {
  const time = clock(t)
  const menu = overlay()
  await settle()
  log.length = 0
  let opened = 0
  back.handOff(() => menu.shut(), () => opened++)
  await settle()
  time.tick(0)
  await settle()
  assert.deepEqual(log, ['back'])
  assert.equal(frames.length, 0, 'no frame is asked for while the step back is under way')
  pop()
  await settle()
  assert.equal(frames.length, 1)
  frame()
  assert.equal(opened, 0, 'not on the first frame')
  frame()
  assert.equal(opened, 1, 'on the second')
  assert.equal(menu.closed, 0, 'the menu was closed by handOff, not by Back')
})

test('Back onto a step a panel left on a page since left passes over it, the way the history was going', async () => {
  entries = [page('/starred'), page('/starred', { overlay: true }), page('/chat/x')]
  at = 2
  pop()
  await settle()
  assert.deepEqual(log, ['window back'], 'passed over going back')
  pop()
  await settle()
  assert.deepEqual(log, ['window back'], 'the step it took is its own, and takes no other')
  pop('FORWARD')
  await settle()
  assert.deepEqual(log, ['window back', 'window forward'], 'and going forward, onwards')
  pop('FORWARD')
  await settle()
  at = 0
  pop('GO', 1)
  await settle()
  assert.deepEqual(log.at(-1), 'window forward', 'a jump forward counts as forward')
  pop('BACK')
  await settle()
  // An ordinary page's entry is left as it is.
  log.length = 0
  entries = [page('/chats'), page('/chat/x')]
  at = 1
  pop()
  await settle()
  assert.deepEqual(log, [])
})

test('the slide between the list and a chat: only on a phone, and never over an edge swipe of the phone’s own', async (t) => {
  const time = clock(t)
  back.watchEdgeSwipes()
  const nav = (from: string | undefined, to: string, pathChanged = true) => back.navTypes({ ...(from ? { fromLocation: { pathname: from } } : {}), toLocation: { pathname: to }, pathChanged })
  assert.deepEqual(nav('/chats', '/chat/abc'), ['chat-in'])
  assert.deepEqual(nav('/chats', '/chat'), ['chat-in'])
  assert.deepEqual(nav('/chat/abc', '/chats'), ['chat-out'])
  assert.equal(nav('/chats', '/settings'), false)
  assert.equal(nav('/chats', '/chatsy'), false)
  assert.equal(nav('/chat/a', '/chat/b'), false)
  assert.equal(nav('/chats', '/chat/abc', false), false, 'the same page')
  assert.equal(nav(undefined, '/chat/abc'), false, 'the first page')
  screen['(max-width: 639px)'] = false
  assert.equal(nav('/chats', '/chat/abc'), false, 'a computer changes at once')
  screen['(max-width: 639px)'] = true
  const undo = put({ matchMedia: undefined })
  assert.equal(nav('/chats', '/chat/abc'), false)
  undo()

  const lift = (x = 200) => w.dispatchEvent(touch('touchend', [], { changedTouches: [finger(x, 300)] }))
  // From the left edge: not while the finger is down, and not until 900 ms after it lifts, however long it was held.
  w.dispatchEvent(touch('touchstart', [finger(10, 300)]))
  assert.equal(nav('/chat/a', '/chats'), false)
  time.tick(3000)
  assert.equal(nav('/chat/a', '/chats'), false, 'held')
  lift()
  time.tick(899)
  assert.equal(nav('/chat/a', '/chats'), false)
  time.tick(1)
  assert.deepEqual(nav('/chat/a', '/chats'), ['chat-out'])
  // From the right edge: a plain tap there (a row's unread count) still slides.
  w.dispatchEvent(touch('touchstart', [finger(380, 300)]))
  lift(380)
  assert.deepEqual(nav('/chats', '/chat/a'), ['chat-in'])
  // Moved inwards by 8 px is not yet a swipe; by 9 it is.
  w.dispatchEvent(touch('touchstart', [finger(380, 300)]))
  w.dispatchEvent(touch('touchmove', [finger(372, 300)]))
  assert.deepEqual(nav('/chats', '/chat/a'), ['chat-in'])
  w.dispatchEvent(touch('touchmove', [finger(371, 300)]))
  assert.equal(nav('/chats', '/chat/a'), false)
  lift(371)
  time.tick(900)
  assert.deepEqual(nav('/chats', '/chat/a'), ['chat-in'])
  // iOS cancelling a touch from the right edge has taken it for its swipe forward.
  w.dispatchEvent(touch('touchstart', [finger(380, 300)]))
  w.dispatchEvent(touch('touchcancel', []))
  assert.equal(nav('/chats', '/chat/a'), false)
  time.tick(900)
  assert.deepEqual(nav('/chats', '/chat/a'), ['chat-in'])
  // A touch in the middle, a cancelled one there, and a touch with no finger change nothing.
  w.dispatchEvent(touch('touchstart', [finger(200, 300)]))
  w.dispatchEvent(touch('touchcancel', []))
  w.dispatchEvent(touch('touchstart', []))
  w.dispatchEvent(touch('touchmove', []))
  assert.deepEqual(nav('/chats', '/chat/a'), ['chat-in'])
})

test('on an iPhone a step through the history the app did not ask for is the phone’s own swipe, and never slides', () => {
  // The owner's recording, 2026-12-12: swiping back while the chat was still scrolling from a flick. The finger that
  // stops a moving scroll is never shown to the page, so no edge touch was seen, and the page slid the chat out
  // again after the phone had already done it. What the page always knows is whether its own arrow asked.
  const nav = (from: string, to: string) => back.navTypes({ fromLocation: { pathname: from }, toLocation: { pathname: to }, pathChanged: true })
  // The router's history, as it tells its listeners of each step.
  const told: Array<(e: { action: { type: string } }) => void> = []
  const asked: string[] = []
  const h = { subscribe: (f: (typeof told)[number]) => void told.push(f), back: () => void asked.push('back') }
  const tell = (type: string) => told.forEach((f) => f({ action: { type } }))
  back.watchSteps({ history: h }, true)
  assert.equal(told.length, 1)
  const step = (type = 'BACK') => tell(type)

  // A row tapped: a new step, with no finger at the edge. It slides in.
  tell('PUSH')
  assert.deepEqual(nav('/chats', '/chat/a'), ['chat-in'])
  // A step back nobody on the page asked for, and no touch seen at the edge: the phone's swipe. No slide.
  step()
  assert.equal(nav('/chat/a', '/chats'), false)
  // The swipe forward again, the same.
  step('FORWARD')
  assert.equal(nav('/chats', '/chat/a'), false)
  // The arrow at the top of the chat: the page's own step, which the phone has not moved. It slides out.
  back.backByArrow(h)
  assert.deepEqual(asked, ['back'])
  step()
  assert.deepEqual(nav('/chat/a', '/chats'), ['chat-out'])
  // Asking is used up by the step it asked for: the next step back is the phone's again.
  tell('PUSH')
  step('GO')
  assert.equal(nav('/chat/a', '/chats'), false)
  // A step that replaces the page (the arrow on a chat with no list beneath) is the page's own too.
  tell('REPLACE')
  assert.deepEqual(nav('/chat/a', '/chats'), ['chat-out'])

  // Anywhere else every Back may be a button's, with nothing moving the screen, so it slides as before.
  back.watchSteps({ history: h }, false)
  assert.equal(told.length, 1, 'still one listener')
  tell('PUSH')
  step()
  assert.deepEqual(nav('/chat/a', '/chats'), ['chat-out'])
})

test('the list is beneath a chat only when the chat was opened from it', () => {
  back.noteNav('/chats', '/chat/a')
  assert.equal(back.listBeneath(), true)
  back.noteNav('/chat/a', '/chat/b')
  assert.equal(back.listBeneath(), true, 'from one chat to another keeps what was beneath')
  back.noteNav('/chat/b', '/settings')
  assert.equal(back.listBeneath(), false)
  back.noteNav(undefined, '/chat/a')
  assert.equal(back.listBeneath(), false, 'opened straight on a chat')
  back.noteNav('/chat/a', '/chat/b')
  assert.equal(back.listBeneath(), false)
  back.noteNav('/starred', '/chat/a')
  assert.equal(back.listBeneath(), false)
})

test('Android’s Back is taken only on a chat with nothing beneath it, and goes to the list; only on a phone', () => {
  class Watcher {
    static made: Watcher[] = []
    onclose: (() => void) | null = null
    gone = false
    constructor() {
      Watcher.made.push(this)
    }
    destroy() {
      this.gone = true
    }
  }
  let moved: () => void = () => {}
  const r = {
    history: { location: { pathname: '/chat/a', state: { __TSR_index: 0 } as unknown }, subscribe: (f: () => void) => void (moved = f) },
    navigate: (o: { to: string; replace: boolean }) => void log.push(`navigate ${o.to}${o.replace ? ' replace' : ''}`),
  }
  const at = (pathname: string, index: number) => ((r.history.location = { pathname, state: { __TSR_index: index } }), moved())
  log.length = 0
  back.watchAndroidBack(r, true)
  assert.equal(Watcher.made.length, 0, 'a browser without CloseWatcher is left to its own Back')
  ;(w as unknown as { CloseWatcher?: typeof Watcher }).CloseWatcher = Watcher
  const t0 = () => delete (w as unknown as { CloseWatcher?: typeof Watcher }).CloseWatcher
  try {
    back.watchAndroidBack(r, false)
    assert.equal(Watcher.made.length, 0, 'an iPhone or a computer is left alone')

    back.watchAndroidBack(r, true)
    assert.equal(Watcher.made.length, 1, 'armed on a chat the app opened straight onto')
    moved()
    assert.equal(Watcher.made.length, 1, 'one watcher at a time')
    Watcher.made[0]!.onclose!()
    assert.deepEqual(log, ['navigate /chats replace'], 'nothing beneath: it goes to the list')
    at('/chats', 0)
    assert.equal(Watcher.made.length, 1, 'not armed on the list')

    // Opened from the list: a step lies beneath, so Back is Chrome's own, with its picture of the list.
    at('/chat/b', 1)
    assert.equal(Watcher.made.length, 1, 'not armed with the list beneath')
    at('/chat', 3)
    assert.equal(Watcher.made.length, 1, 'nor with anything else beneath')

    // A panel over a chat with nothing beneath adds a step: the watcher goes while it is open, and comes back after.
    at('/chat/b', 0)
    assert.equal(Watcher.made.length, 2)
    at('/chat/b', 1)
    assert.equal(Watcher.made[1]!.gone, true, 'let go while a step lies beneath')
    at('/chat/b', 0)
    assert.equal(Watcher.made.length, 3, 'armed again once the panel has gone')
    at('/settings', 0)
    assert.equal(Watcher.made[2]!.gone, true, 'let go off the chat')
    at('/chat/join/xyz', 0)
    assert.equal(Watcher.made.length, 3, 'an invite page is not a chat')
    screen['(max-width: 639px)'] = false
    at('/chat/b', 0)
    assert.equal(Watcher.made.length, 3, 'a computer is not armed')
    screen['(max-width: 639px)'] = true

    // Back fired after the page had already left the chat does nothing.
    at('/chat/b', 0)
    r.history.location = { pathname: '/settings', state: { __TSR_index: 0 } }
    log.length = 0
    Watcher.made.at(-1)!.onclose!()
    assert.deepEqual(log, [])

    // A browser that refuses another watcher (it allows one per tap) leaves Back as it was.
    ;(w as unknown as { CloseWatcher?: unknown }).CloseWatcher = class {
      constructor() {
        throw new Error('NotAllowedError')
      }
    }
    r.history.location = { pathname: '/chat/b', state: { __TSR_index: 0 } }
    assert.doesNotThrow(() => back.watchAndroidBack(r, true))
  } finally {
    t0()
  }
})

test('a step is marked for the browser to put the scroll back whenever a page whose window scrolls is on either side; the chat keeps manual', () => {
  const marks: string[] = []
  const h = w.history as unknown as { scrollRestoration?: string }
  let resolved: (e: { toLocation: { pathname: string } }) => void = () => {}
  const r = {
    history: {
      location: { pathname: '/chats' },
      push(path: string) {
        marks.push(`${r.history.location.pathname} > ${path}: ${h.scrollRestoration}`)
        r.history.location = { pathname: path }
      },
    },
    subscribe: (_e: 'onResolved', f: typeof resolved) => void (resolved = f),
  }
  back.keepSwipePictures(r as never)
  assert.equal(h.scrollRestoration, 'manual', 'the chat list, as shown at the start')
  const go = (to: string) => (r.history.push(to), resolved({ toLocation: { pathname: to } }))
  go('/chat/a')
  go('/settings')
  assert.equal(h.scrollRestoration, 'auto', 'Settings, once shown')
  go('/settings/general')
  r.history.location = { pathname: '/chats' }
  resolved({ toLocation: { pathname: '/chats' } })
  go('/chat')
  go('/chat')
  assert.deepEqual(marks, [
    '/chats > /chat/a: manual',
    '/chat/a > /settings: auto',
    '/settings > /settings/general: auto',
    '/chats > /chat: manual',
    '/chat > /chat: manual',
  ])
})

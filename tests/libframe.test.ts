// lib/frame.ts: Chat on a phone pinned to what is visible above the keyboard, the page behind it locked (counted, so
// two pages pinning at once never leave it pinned), the conversation kept at its bottom as its box changes, the
// floating date shown only while scrolling, and the colour behind the status bar. The phone's visual viewport,
// observers and layout are stand-ins; what is asserted is what frame.ts sets and when.
import { DARK, LIGHT } from '../shared/tokens.ts'
import { PHONE } from '../web/src/lib/width.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { El, clock, media, noStorage, put, storage, win } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'

const frame = await import('../web/src/lib/frame.ts')

/** An element with the few layout facts frame.ts reads. */
class Box extends El {
  clientHeight = 0
  scrollHeight = 0
  scrollTop = 0
  top = 0
  value?: string
  type?: string
  contains(x: unknown): boolean {
    for (let e = x as El | null; e; e = e.parentElement) if (e === this) return true
    return false
  }
  getBoundingClientRect() {
    return { top: this.top }
  }
  toggleAttribute(k: string, on: boolean) {
    if (on) this.setAttribute(k, '')
    else this.removeAttribute(k)
  }
  querySelectorAll(q: string): Box[] {
    const all: Box[] = []
    const walk = (e: El) => e.children.forEach((c) => (all.push(c as Box), walk(c)))
    walk(this)
    if (q === '[data-day]') return all.filter((e) => e.hasAttribute('data-day'))
    if (q === '[id^="m-"]') return all.filter((e) => String(e.id ?? '').startsWith('m-'))
    throw new Error(`a selector this stand-in does not know: ${q}`)
  }
}

const clocks = new WeakMap<TestContext, ReturnType<typeof clock>>()
/** Mounts a hook given one ref for its life, as useRef gives a component one (a new object each draw re-runs effects). */
function withRef<T>(use: (r: { current: never }) => T, current: unknown) {
  const ref = { current } as { current: never }
  return mount(() => use(ref))
}

/** A phone (or a computer) with a visual viewport, a page to pin, and observers that run when told. */
function phone(t: TestContext, o: { phone?: boolean; coarse?: boolean; viewport?: boolean; store?: Storage } = {}) {
  const time = clocks.get(t) ?? clocks.set(t, clock(t)).get(t)!
  const flags: Record<string, boolean> = { [PHONE]: o.phone ?? true, '(pointer: coarse)': o.coarse ?? true }
  const vv = Object.assign(new EventTarget(), { height: 852, offsetTop: 0 })
  const root = new Box('html')
  const body = new Box('body')
  const head = new Box('head')
  const doc = Object.assign(new EventTarget(), { documentElement: root, body, head, activeElement: null as unknown, querySelector: (_q: string) => head.children.find((c) => c.name === 'theme-color') ?? null, createElement: (tag: string) => new Box(tag) })
  const frames: Array<() => void> = []
  const resized: Array<{ run: () => void; watched: unknown[]; gone: boolean }> = []
  const mutated: Array<{ run: () => void; gone: boolean; options?: unknown }> = []
  const w = win({ innerHeight: 852, matchMedia: media(flags), ...(o.viewport === false ? {} : { visualViewport: vv }) })
  t.after(
    put({
      window: w,
      document: doc,
      localStorage: o.store ?? storage(),
      HTMLElement: Box,
      requestAnimationFrame: (f: () => void) => frames.push(f),
      cancelAnimationFrame: () => {},
      getComputedStyle: (el: Box) => ({ getPropertyValue: (v: string) => String(el.style[v] ?? '') }),
      ResizeObserver: class {
        r: (typeof resized)[number]
        constructor(run: () => void) {
          this.r = { run, watched: [], gone: false }
          resized.push(this.r)
        }
        observe(x: unknown) {
          this.r.watched.push(x)
        }
        disconnect() {
          this.r.gone = true
        }
      },
      MutationObserver: class {
        m: (typeof mutated)[number]
        constructor(run: () => void) {
          this.m = { run, gone: false }
          mutated.push(this.m)
        }
        observe(_x: unknown, options: unknown) {
          this.m.options = options
        }
        disconnect() {
          this.m.gone = true
        }
      },
    }),
  )
  /** The phone reporting a new visible box (a keyboard, or a pan to show the field). */
  const resize = (height: number, offsetTop = vv.offsetTop) => {
    const panned = offsetTop !== vv.offsetTop
    Object.assign(vv, { height, offsetTop })
    vv.dispatchEvent(new Event(panned ? 'scroll' : 'resize'))
  }
  return { time, flags, vv, root, body, head, doc, w, frames, resized, mutated, resize, frame: () => frames.splice(0).forEach((f) => f()) }
}
const pinned = (p: ReturnType<typeof phone>) => [p.root.style.overflow, p.body.style.position]

test('the page is pinned while any Chat page pins it, and free only once the last lets go', (t) => {
  const p = phone(t)
  const list = mount(() => frame.usePinnedPage())
  let on = true
  const chat = mount(() => frame.usePinnedPage(on))
  assert.deepEqual(pinned(p), ['hidden', 'fixed'])
  assert.deepEqual([p.root.style.overscrollBehavior, p.body.style.overflow, p.body.style.inset, p.body.style.width], ['none', 'hidden', '0', '100%'])
  list.unmount()
  assert.deepEqual(pinned(p), ['hidden', 'fixed'], 'the chat still pins it (owner, 2026-12-03)')
  on = false
  chat.redraw()
  assert.deepEqual(pinned(p), ['', ''])
  on = true
  chat.redraw()
  assert.deepEqual(pinned(p), ['hidden', 'fixed'])
  chat.unmount()
  assert.deepEqual(pinned(p), ['', ''])
  const computer = phone(t, { phone: false })
  mount(() => frame.usePinnedPage())
  assert.deepEqual(pinned(computer), [undefined, undefined], 'a computer’s page is never pinned')
})

test('the chat’s frame is the visible box: the keyboard opening glides it up, and is told', (t) => {
  const p = phone(t)
  const box = new Box('div')
  const h = withRef(frame.useVisibleFrame, box)
  assert.deepEqual([box.style.position, box.style.top, box.style.height, box.style.transition, h.result], ['fixed', '0', '852px', 'none', false])
  assert.deepEqual(pinned(p), ['hidden', 'fixed'], 'and the page behind it is pinned')
  p.resize(500)
  assert.deepEqual([box.style.height, box.style.transition, h.result], ['500px', 'height 300ms cubic-bezier(0.22, 0.8, 0.26, 1)', true])
  assert.equal(localStorage.getItem('impulse:keyboard-height'), '352', 'the keyboard’s height, for next time')
  assert.equal(frame.keyboardRoom(), 352)
  p.resize(500, 40)
  assert.equal(box.style.transform, 'translate3d(0, 40px, 0)', 'panned by the phone to show the field')
  p.resize(470, 40)
  assert.equal(box.style.transition, 'none', 'a field growing a line is not a keyboard: no glide')
  p.resize(470, 0)
  p.resize(852, 0)
  assert.deepEqual([box.style.height, box.style.transform, h.result], ['852px', '', false])
  p.resize(740)
  assert.equal(h.result, false, 'a bar of 112 px (a hardware keyboard’s) is not the keyboard')
  p.resize(900)
  p.resize(852)
  assert.equal(h.result, false, 'the tallest seen is the screen without a keyboard')
  h.unmount()
  assert.deepEqual([box.style.position, box.style.height, box.style.transition], ['', '', ''])
  assert.deepEqual(pinned(p), ['', ''])
  p.resize(300)
  assert.equal(box.style.height, '', 'not followed once gone')
})

test('a keyboard’s height is remembered only when it is a keyboard’s (150 to 600 px)', (t) => {
  const p = phone(t)
  const box = new Box('div')
  const h = withRef(frame.useVisibleFrame, box)
  p.resize(852 - 140)
  assert.equal(localStorage.getItem('impulse:keyboard-height'), null, '140 px')
  p.resize(852)
  p.resize(852 - 700)
  assert.equal(localStorage.getItem('impulse:keyboard-height'), null, '700 px')
  p.resize(852)
  p.resize(852 - 300)
  assert.equal(localStorage.getItem('impulse:keyboard-height'), '300')
  h.unmount()
  localStorage.setItem('impulse:keyboard-height', '90')
  assert.equal(frame.keyboardRoom(), undefined)
  const off = phone(t, { store: noStorage() })
  assert.equal(frame.keyboardRoom(), undefined)
  const h2 = withRef(frame.useVisibleFrame, new Box('div'))
  assert.doesNotThrow(() => off.resize(500))
  h2.unmount()
})

test('a field tapped moves the frame at once by the keyboard measured last time, and back when the field lets go', (t) => {
  const p = phone(t)
  localStorage.setItem('impulse:keyboard-height', '336')
  const box = new Box('div')
  const field = Object.assign(new Box('textarea'), {})
  const other = Object.assign(new Box('input'), { type: 'text' })
  const tick = Object.assign(new Box('input'), { type: 'checkbox' })
  box.append(field, other, tick)
  const h = withRef(frame.useVisibleFrame, box)
  const focus = (type: 'focusin' | 'focusout', target: Box) => p.doc.dispatchEvent(Object.defineProperty(new Event(type), 'target', { value: target }))
  focus('focusin', tick)
  assert.equal(h.result, false, 'a checkbox brings no keyboard')
  focus('focusin', new Box('textarea'))
  assert.equal(h.result, false, 'a field outside the chat')
  focus('focusin', field)
  assert.deepEqual([box.style.height, h.result], ['516px', true])
  focus('focusin', other)
  assert.equal(box.style.height, '516px', 'already open')
  // The cursor going straight to another field keeps it open.
  focus('focusout', field)
  p.doc.activeElement = other
  p.time.tick(30)
  assert.equal(h.result, true)
  focus('focusout', tick)
  p.doc.activeElement = null
  focus('focusout', other)
  p.time.tick(29)
  assert.equal(h.result, true)
  p.time.tick(1)
  assert.deepEqual([box.style.height, h.result], ['852px', false])
  h.unmount()
})

test('without a measured keyboard, or with a mouse, a tapped field waits for the phone’s own report', (t) => {
  const p = phone(t, { coarse: false })
  localStorage.setItem('impulse:keyboard-height', '336')
  const box = new Box('div')
  const field = new Box('textarea')
  box.append(field)
  const h = withRef(frame.useVisibleFrame, box)
  p.doc.dispatchEvent(Object.defineProperty(new Event('focusin'), 'target', { value: field }))
  p.doc.dispatchEvent(Object.defineProperty(new Event('focusout'), 'target', { value: field }))
  frame.keyboardSwap(true)
  assert.deepEqual([box.style.height, h.result], ['852px', false])
  h.unmount()
  const q = phone(t)
  const box2 = new Box('div')
  const field2 = new Box('textarea')
  box2.append(field2)
  const h2 = withRef(frame.useVisibleFrame, box2)
  q.doc.dispatchEvent(Object.defineProperty(new Event('focusin'), 'target', { value: field2 }))
  assert.equal(h2.result, false, 'no keyboard measured on this phone yet')
  h2.unmount()
})

test('the emoji panel and the keyboard swap places in one step, the panel the keyboard’s height', (t) => {
  const p = phone(t)
  localStorage.setItem('impulse:keyboard-height', '336')
  const box = new Box('div')
  const h = withRef(frame.useVisibleFrame, box)
  frame.keyboardSwap(true)
  assert.deepEqual([box.style.height, box.style.transition, h.result], ['516px', 'none', true])
  frame.keyboardSwap(false)
  assert.deepEqual([box.style.height, box.style.transition, h.result], ['852px', 'none', false], 'no glide while swapping')
  p.time.tick(701)
  p.resize(500)
  assert.equal(box.style.transition, 'height 300ms cubic-bezier(0.22, 0.8, 0.26, 1)', 'the next real keyboard glides again')
  h.unmount()
  assert.doesNotThrow(() => frame.keyboardSwap(true), 'nothing to swap once the chat is gone')
})

test('a computer, or a browser without a visual viewport, is left as it is', (t) => {
  const box = new Box('div')
  phone(t, { phone: false })
  withRef(frame.useVisibleFrame, box).unmount()
  phone(t, { viewport: false })
  withRef(frame.useVisibleFrame, box).unmount()
  withRef(frame.useVisibleFrame, null).unmount()
  assert.deepEqual([box.style.position, box.style.height], [undefined, undefined])
})

// ---- The conversation kept at its bottom ----------------------------------------------------------------------------

function conversation(t: TestContext) {
  const p = phone(t)
  const s = new Box('div')
  Object.assign(s, { clientHeight: 600, scrollHeight: 3000, scrollTop: 2400 })
  const list = new Box('div')
  const m1 = Object.assign(new Box('div'), { id: 'm-1' })
  list.append(m1)
  s.append(list)
  const h = withRef(frame.useBottomAnchor, s)
  const [box, grew] = p.resized
  const [parts] = p.mutated
  return { p, s, list, h, box: box!, grew: grew!, parts: parts!, scroll: () => s.dispatchEvent(new Event('scroll')) }
}

test('at the bottom, the conversation stays at the bottom as its box shrinks and grows', (t) => {
  const c = conversation(t)
  c.s.clientHeight = 300
  c.box.run()
  assert.equal(c.s.scrollTop, 2700)
  c.s.scrollTop = 0
  c.p.frame()
  assert.equal(c.s.scrollTop, 2700, 'again once the phone has finished moving things')
  c.s.clientHeight = 600
  c.box.run()
  assert.equal(c.s.scrollTop, 2400)
  c.box.run()
  assert.equal(c.s.scrollTop, 2400, 'no change of size: nothing')
})

test('scrolled up, the same place is kept from the bottom; a few pixels from it counts as the bottom', (t) => {
  const c = conversation(t)
  c.s.scrollTop = 2000
  c.scroll()
  c.s.clientHeight = 300
  c.box.run()
  assert.equal(c.s.scrollTop, 2300, '400 from the bottom, as before')
  // A scroll the browser made itself because the box changed size is not the person's.
  c.s.clientHeight = 500
  c.s.scrollTop = 0
  c.scroll()
  c.box.run()
  assert.equal(c.s.scrollTop, 2100, 'still 400 from the bottom')
  c.s.scrollTop = 2493
  c.scroll()
  c.s.clientHeight = 600
  c.box.run()
  assert.equal(c.s.scrollTop, 2400, '7 px from the bottom is the bottom')
})

test('the conversation growing with no new message keeps the newest in sight; a new message is left to its own scroll', (t) => {
  const c = conversation(t)
  assert.deepEqual(c.grew.watched, [c.list], 'each part of it is watched')
  c.s.scrollHeight = 3300
  c.grew.run()
  assert.equal(c.s.scrollTop, 2700, 'a picture arriving above pushed the newest down: back at the bottom')
  c.list.append(Object.assign(new Box('div'), { id: 'm-2' }))
  c.s.scrollHeight = 3400
  c.grew.run()
  assert.equal(c.s.scrollTop, 2700, 'a new message: left alone')
  c.s.setAttribute('data-going', '')
  c.s.scrollHeight = 3500
  c.grew.run()
  assert.equal(c.s.scrollTop, 2700, 'not while it scrolls itself to an older message')
  c.s.removeAttribute('data-going')
  c.s.scrollTop = 1000
  c.scroll()
  c.grew.run()
  assert.equal(c.s.scrollTop, 1000, 'not when the person is reading further up')
  const typing = new Box('div')
  c.s.append(typing)
  c.parts.run()
  assert.ok(c.grew.watched.includes(typing), 'a part that arrives later is watched too')
  c.h.unmount()
  assert.deepEqual([c.box.gone, c.grew.gone, c.parts.gone], [true, true, true])
})

test('without ResizeObserver the conversation is left as it is', (t) => {
  phone(t)
  put({ ResizeObserver: undefined })
  const s = Object.assign(new Box('div'), { scrollTop: 5 })
  withRef(frame.useBottomAnchor, s).unmount()
  withRef(frame.useBottomAnchor, null).unmount()
  assert.equal(s.scrollTop, 5)
})

// ---- The floating date, and the colour behind the status bar -------------------------------------------------------

test('a day’s label floats once its day has gone above the top, and is seen only while scrolling', (t) => {
  const p = phone(t)
  const s = Object.assign(new Box('div'), { top: 100 })
  const day = (top: number) => {
    const section = Object.assign(new Box('section'), { top })
    const label = new Box('div', { 'data-day': '' })
    section.append(label)
    s.append(section)
    return label
  }
  const yesterday = day(-500)
  const today = day(97)
  const h = withRef(frame.useFloatingDates, s)
  assert.deepEqual([yesterday.hasAttribute('data-floating'), today.hasAttribute('data-floating')], [true, false], '3 px above the top is still in its place')
  s.dispatchEvent(new Event('scroll'))
  assert.equal(s.hasAttribute('data-scrolling'), true)
  ;(today.parentElement as Box).top = 50
  p.frame()
  assert.equal(today.hasAttribute('data-floating'), true)
  p.time.tick(999)
  s.dispatchEvent(new Event('scroll'))
  p.time.tick(999)
  assert.equal(s.hasAttribute('data-scrolling'), true, 'a second after the last scroll, not the first')
  p.time.tick(1)
  assert.equal(s.hasAttribute('data-scrolling'), false)
  const older = day(-900)
  p.mutated[0]!.run()
  p.frame()
  assert.equal(older.hasAttribute('data-floating'), true, 'days loaded later are marked too')
  const orphan = new Box('div', { 'data-day': '' })
  s.append(orphan)
  orphan.parentElement = null
  assert.doesNotThrow(() => (p.mutated[0]!.run(), p.frame()))
  h.unmount()
  withRef(frame.useFloatingDates, null).unmount()
})

test('the status bar takes the colour at the top of the page, follows light and dark, and is given back', (t) => {
  const p = phone(t)
  const page = new Box('div')
  page.style['--chat-top'] = ' #0b141a '
  let on = true
  const h = withRef((r) => frame.useTopColour(r, '--chat-top', on), page)
  const meta = p.head.children[0]!
  assert.deepEqual([meta.tagName, meta.name, meta.content, p.root.style.backgroundColor], ['META', 'theme-color', '#0b141a', '#0b141a'], 'made when the page has none')
  page.style['--chat-top'] = '#f0f2f5'
  p.mutated[0]!.run()
  assert.equal(meta.content, '#f0f2f5', 'read again when the theme changes')
  assert.deepEqual(p.mutated[0]!.options, { attributes: true, attributeFilter: ['data-theme'] })
  on = false
  h.redraw()
  assert.deepEqual([meta.content, p.root.style.backgroundColor], [LIGHT.paper, ''])
  p.root.dataset.theme = 'dark'
  on = true
  h.redraw()
  assert.equal(p.head.children.length, 1, 'the page’s own tag is used again')
  h.unmount()
  assert.equal(meta.content, DARK.paper)
  page.style['--chat-top'] = ''
  const empty = withRef((r) => frame.useTopColour(r, '--chat-top'), page)
  assert.equal(meta.content, DARK.paper, 'no colour: nothing set')
  empty.unmount()
  withRef((r) => frame.useTopColour(r, '--chat-top'), null).unmount()
})

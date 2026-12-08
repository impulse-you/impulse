// The page around Chat, from web/src/lib: the keyboard on a computer (lib/shortcuts.ts, past what
// tests/shortcuts.test.ts covers), calls to the server (lib/api.ts), the data the server put in the page
// (lib/boot.ts), the tab's title and focus (lib/page.ts), keeping an open page on the latest build (lib/fresh.ts),
// notifications (lib/push.ts), and the small helpers lib/phone.ts and lib/utils.ts.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { El, as, clock, ev, put, settle, win, lib } from './helpers/browser.ts'
import { mount } from './helpers/hooks.ts'

const { shortcutOf, startsTyping, useShortcuts } = await import('../web/src/lib/shortcuts.ts')
const { ApiError, api } = await import('../web/src/lib/api.ts')
const { startFromPage, visitor } = await import('../web/src/lib/boot.ts')
const { focusHeading, setTitleCount, useTitle } = await import('../web/src/lib/page.ts')
const { refreshIfBehind, safeToReload, keepFresh } = await import('../web/src/lib/fresh.ts')
const push = await lib('push')
const { formatPhone } = await import('../web/src/lib/phone.ts')
const { cn } = await import('../web/src/lib/utils.ts')

// ---- The keyboard on a computer --------------------------------------------------------------------------------------

const key = (code: string, o: { ctrl?: boolean; alt?: boolean; meta?: boolean; shift?: boolean } = {}) =>
  ev<KeyboardEvent>('keydown', { code, key: code.slice(3).toLowerCase(), ctrlKey: !!o.ctrl, altKey: !!o.alt, metaKey: !!o.meta, shiftKey: !!o.shift, getModifierState: () => false })

test('shortcuts are Cmd+Ctrl on a Mac and Ctrl+Alt elsewhere, read from the computer itself', (t) => {
  t.after(put({ navigator: { platform: 'MacIntel' } }))
  assert.equal(shortcutOf(key('KeyN', { meta: true, ctrl: true })), 'N')
  assert.equal(shortcutOf(key('KeyN', { ctrl: true, alt: true })), undefined)
  put({ navigator: { platform: 'Win32' } })
  assert.equal(shortcutOf(key('KeyN', { ctrl: true, alt: true })), 'N')
  put({ navigator: undefined })
  assert.equal(shortcutOf(key('KeyN', { ctrl: true, alt: true })), 'N', 'no navigator: not a Mac')
  assert.equal(shortcutOf(key('Digit1', { ctrl: true, alt: true })), undefined, 'letters only')
})

test('a shortcut held runs its action, once, and the browser’s own is held back; only while on', (t) => {
  const w = win()
  t.after(put({ window: w, navigator: { platform: 'Linux x86_64' } }))
  const ran: string[] = []
  let on = true
  let map: Record<string, () => void> = { N: () => void ran.push('new chat'), 'shift+U': () => void ran.push('unread') }
  const h = mount(() => useShortcuts(on, map))
  const press = (e: KeyboardEvent) => (w.dispatchEvent(e), e.defaultPrevented)
  assert.equal(press(key('KeyN', { ctrl: true, alt: true })), true)
  assert.equal(press(key('KeyU', { ctrl: true, alt: true, shift: true })), true)
  assert.equal(press(key('KeyQ', { ctrl: true, alt: true })), false, 'not one of ours: left to the browser')
  assert.equal(press(key('KeyN')), false)
  assert.deepEqual(ran, ['new chat', 'unread'])
  map = { N: () => void ran.push('newer') }
  h.redraw()
  press(key('KeyN', { ctrl: true, alt: true }))
  assert.deepEqual(ran.at(-1), 'newer', 'the latest actions, without listening again')
  on = false
  h.redraw()
  assert.equal(press(key('KeyN', { ctrl: true, alt: true })), false)
  on = true
  h.redraw()
  h.unmount()
  assert.equal(press(key('KeyN', { ctrl: true, alt: true })), false, 'taken down')
  assert.equal(ran.length, 3)
})

test('a plain letter typed outside any field, menu or dialog starts a message', () => {
  const inside = (kind: string, attrs: Record<string, string> = {}) => {
    const parent = new El(kind, attrs)
    const child = new El('span')
    parent.append(child)
    return as<Element>(child)
  }
  const body = as<Element>(new El('div'))
  const typed = (k: string, target: Element | null = body, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {}) => startsTyping({ key: k, target, ctrlKey: false, metaKey: false, altKey: false, ...mods })
  assert.equal(typed('h'), true)
  assert.equal(typed('É'), true)
  assert.equal(typed('?'), true)
  assert.equal(typed('h', null), true)
  assert.equal(typed('h', {} as Element), true, 'a target that is not an element')
  for (const no of [' ', 'Enter', 'ArrowUp', 'Tab']) assert.equal(typed(no), false, no)
  for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) assert.equal(typed('c', body, { [mod]: true }), false, mod)
  for (const [kind, attrs] of [['input'], ['textarea'], ['select'], ['button'], ['a'], ['div', { contenteditable: 'true' }], ['div', { role: 'dialog' }], ['div', { role: 'menu' }], ['div', { role: 'listbox' }]] as Array<[string, Record<string, string>?]>)
    assert.equal(typed('h', inside(kind, attrs)), false, `${kind} ${JSON.stringify(attrs ?? {})}`)
  assert.equal(typed('h', inside('div', { contenteditable: 'false' })), true)
})

// ---- The server ---------------------------------------------------------------------------------------------------

function server(t: TestContext, answer: (url: string, init: RequestInit) => { status: number; body: string }) {
  const asked: Array<{ url: string; init: RequestInit }> = []
  t.after(
    put({
      fetch: async (url: string, init: RequestInit) => {
        asked.push({ url, init })
        const a = answer(url, init)
        return new Response(a.body, { status: a.status })
      },
    }),
  )
  return asked
}

test('a call to the server: GET with nothing to send, POST with JSON, and the server’s own words on a refusal', async (t) => {
  const asked = server(t, (url) => (url.endsWith('/bad') ? { status: 422, body: '{"error":"Too long.","limit":4096}' } : url.endsWith('/down') ? { status: 502, body: '<html>Bad gateway</html>' } : { status: 200, body: '{"ok":true}' }))
  assert.deepEqual(await api('/me'), { ok: true })
  assert.deepEqual(asked[0], { url: '/api/me', init: { method: 'GET', headers: {}, credentials: 'same-origin' } })
  await api('/chat/send', { text: 'hi' })
  assert.deepEqual(asked[1]!.init, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: '{"text":"hi"}' })
  await api('/chat/1', undefined, 'DELETE')
  assert.equal(asked[2]!.init.method, 'DELETE')
  const refused = await api('/bad', {}).catch((e: unknown) => e)
  assert.ok(refused instanceof ApiError)
  assert.deepEqual([refused.message, refused.status, refused.data], ['Too long.', 422, { error: 'Too long.', limit: 4096 }])
  const down = await api('/down').catch((e: unknown) => e as InstanceType<typeof ApiError>)
  assert.deepEqual([down.message, down.status, down.data], ['Something went wrong.', 502, {}])
})

test('the page’s own data seeds the app’s queries once, and "nobody is signed in" is an answer too', (t) => {
  const set: Array<[unknown, unknown]> = []
  const client = { setQueryData: (k: unknown, v: unknown) => void set.push([k, v]) }
  let el: (El & { textContent?: string }) | null = null
  const w = win()
  t.after(put({ window: w, document: { getElementById: (id: string) => (id === 'boot' ? el : null) } }))
  startFromPage(client as never)
  assert.deepEqual(set, [], 'no data: nothing seeded')
  el = Object.assign(new El('script'), { textContent: '{"me":null,"settings":{"theme":"dark"}}' })
  const page = new El('body')
  page.append(el)
  startFromPage(client as never)
  assert.deepEqual(set, [[['settings'], { theme: 'dark' }]])
  assert.equal(visitor.signedOut, true)
  assert.equal((w as unknown as { __hadBoot?: boolean }).__hadBoot, true)
  assert.deepEqual(page.children, [], 'read once, then taken out of the page')
  el = Object.assign(new El('script'), { textContent: '{not json' })
  page.append(el)
  startFromPage(client as never)
  assert.deepEqual(page.children, [], 'unusable data is taken out too, and the app asks the server')
  assert.equal(set.length, 1)
  el = Object.assign(new El('script'), { textContent: '' })
  startFromPage(client as never)
})

test('data from a page kept on the phone counts as made when the server made it, so the app asks again at once', (t) => {
  const set: Array<[unknown, unknown, unknown]> = []
  const client = { setQueryData: (k: unknown, v: unknown, o: unknown) => void set.push([k, v, o]) }
  const madeAt = Date.now() - 3 * 86400_000
  const el = Object.assign(new El('script', { 'data-at': String(madeAt) }), { textContent: '{"chats":[1]}' })
  new El('body').append(el)
  t.after(put({ window: win(), document: { getElementById: (id: string) => (id === 'boot' ? el : null) } }))
  startFromPage(client as never)
  assert.deepEqual(set, [[['chats'], [1], { updatedAt: madeAt }]])
  // A time in the future, or none, is read as now: never fresher than the moment it is read.
  const future = Object.assign(new El('script', { 'data-at': String(Date.now() + 60_000) }), { textContent: '{"chats":[2]}' })
  new El('body').append(future)
  t.after(put({ window: win(), document: { getElementById: (id: string) => (id === 'boot' ? future : null) } }))
  startFromPage(client as never)
  assert.ok((set[1]![2] as { updatedAt: number }).updatedAt <= Date.now())
})

test('the tab’s title names the page, after the unread count; focus goes to the new page’s heading', (t) => {
  const frames: Array<() => void> = []
  let links: El[] = []
  const doc = { title: '', querySelector: (_q: string) => heading as unknown, querySelectorAll: (_q: string) => links }
  let heading: (El & { focused?: unknown }) | null = null
  const scrolled: number[][] = []
  t.after(put({ document: doc, window: win({ scrollTo: (...a: number[]) => void scrolled.push(a) }), requestAnimationFrame: (f: () => void) => frames.push(f) }))
  let title: string | undefined = 'Settings'
  const h = mount(() => useTitle(title))
  assert.equal(doc.title, 'Settings · Impulse')
  setTitleCount(3)
  assert.equal(doc.title, '(3) Settings · Impulse')
  title = ''
  h.redraw()
  assert.equal(doc.title, '(3) Impulse')
  setTitleCount(0)
  assert.equal(doc.title, 'Impulse')
  title = undefined
  h.redraw()
  assert.equal(doc.title, 'Impulse', 'undefined leaves the title as it was')
  focusHeading()
  frames.shift()!()
  assert.deepEqual(scrolled, [], 'no heading: nothing')
  heading = Object.assign(new El('h1'), { focus(o: unknown) { heading!.focused = o } })
  focusHeading()
  assert.equal(heading.focused, undefined, 'on the next frame, once the page has drawn')
  frames.shift()!()
  assert.deepEqual([heading.getAttribute('tabindex'), heading.focused, scrolled], ['-1', { preventScroll: true }, [[0, 0]]])
  // Back to a page already seen: the router has put it back where it was, so nothing scrolls, and focus goes to the
  // link that led to the page just left (a row of Settings), or the heading when the page has none.
  scrolled.length = 0
  heading.focused = undefined
  const link = (href: string) => { const a: El & { focused?: unknown } = Object.assign(new El('a'), { focus(o: unknown) { a.focused = o } }); a.setAttribute('href', href); return a }
  links = [link('/settings/account')]
  focusHeading({ from: '/settings/usage' })
  frames.shift()!()
  assert.deepEqual([heading.focused, scrolled], [{ preventScroll: true }, []], 'no link to it: the heading, where the page is')
  heading.focused = undefined
  const row = link('/settings/usage')
  links = [links[0]!, row]
  focusHeading({ from: '/settings/usage' })
  frames.shift()!()
  assert.deepEqual([row.focused, heading.focused, scrolled], [{ preventScroll: true }, undefined, []])
  const undo = put({ document: undefined })
  assert.doesNotThrow(() => setTitleCount(1), 'no page (drawn on the server): nothing to set')
  undo()
  assert.equal(doc.title, 'Impulse')
})

// ---- Keeping an open page on the latest build ----------------------------------------------------------------------

class Input extends El {
  value = ''
  defaultValue = ''
}
function doc(o: { build?: string; dialog?: boolean; active?: El | null; fields?: Input[] } = {}) {
  return {
    activeElement: o.active ?? null,
    querySelector: (q: string) => (q.startsWith('meta') ? (o.build ? { content: o.build } : null) : o.dialog ? {} : null),
    querySelectorAll: () => o.fields ?? [],
  }
}

test('a reload is safe only when nobody is in the middle of something', (t) => {
  class HTMLElement extends El {
    isContentEditable = false
  }
  t.after(put({ HTMLElement }))
  const d = (o: Parameters<typeof doc>[0]) => safeToReload(doc(o) as never)
  assert.equal(d({}), true)
  assert.equal(d({ dialog: true }), false, 'a dialog open')
  for (const tag of ['input', 'textarea', 'select']) assert.equal(d({ active: new El(tag) }), false, `${tag} has focus`)
  const editable = Object.assign(new HTMLElement('div'), { isContentEditable: true })
  assert.equal(d({ active: editable }), false)
  assert.equal(d({ active: new HTMLElement('button') }), true)
  const typed = Object.assign(new Input('input'), { value: 'half a messa', defaultValue: '' })
  assert.equal(d({ fields: [typed] }), false, 'something typed and not saved')
  const saved = Object.assign(new Input('input'), { value: 'Sam', defaultValue: 'Sam' })
  assert.equal(d({ fields: [saved, new Input('textarea')] }), true)
})

test('the page asks for the latest build when it comes back into view, is shown from memory, or is clicked into', async (t) => {
  const time = clock(t)
  const d = Object.assign(new EventTarget(), { visibilityState: 'hidden', activeElement: null, querySelector: (q: string) => (q.startsWith('meta') ? { content: 'b1' } : null), querySelectorAll: () => [] })
  const w = win()
  const asked: string[] = []
  t.after(put({ document: d, window: w, HTMLElement: El, fetch: async (url: string) => (asked.push(url), new Response('{"build":"b1"}')) }))
  keepFresh()
  const after = async (what: () => void) => {
    asked.length = 0
    what()
    await settle()
    time.tick(60_000)
    return asked.length
  }
  assert.equal(await after(() => d.dispatchEvent(new Event('visibilitychange'))), 0, 'put away: nothing asked')
  d.visibilityState = 'visible'
  assert.equal(await after(() => d.dispatchEvent(new Event('visibilitychange'))), 1)
  assert.equal(await after(() => w.dispatchEvent(new Event('focus'))), 1, 'a laptop window clicked back into')
  assert.equal(await after(() => w.dispatchEvent(ev('pageshow', { persisted: false }))), 0, 'a fresh load is already the latest')
  assert.equal(await after(() => w.dispatchEvent(ev('pageshow', { persisted: true }))), 1, 'shown again from the phone’s memory')
  assert.deepEqual(asked, ['/api/version'])
})

test('an open page behind the server’s build reloads, at most one ask a minute, and never under someone’s hands', async (t) => {
  const reloads: number[] = []
  const page = { d: doc({ build: 'b1' }) }
  t.after(put({ document: new Proxy({}, { get: (_x, k) => (page.d as Record<string | symbol, unknown>)[k] }), location: { reload: () => void reloads.push(1) }, HTMLElement: El }))
  const t0 = Date.UTC(2030, 0, 1)
  const ask = (b: string | null) => async () => b
  page.d = doc({})
  assert.equal(await refreshIfBehind(ask('b2'), t0), false, 'a page with no build (development) is left alone')
  page.d = doc({ build: 'b1' })
  assert.equal(await refreshIfBehind(ask('b1'), t0), false, 'up to date')
  assert.equal(await refreshIfBehind(ask('b2'), t0 + 59_999), false, 'asked within the minute')
  assert.equal(await refreshIfBehind(async () => Promise.reject(new Error('offline')), t0 + 60_000), false)
  assert.equal(await refreshIfBehind(ask(null), t0 + 120_000), false)
  page.d = doc({ build: 'b1', dialog: true })
  assert.equal(await refreshIfBehind(ask('b2'), t0 + 180_000), false, 'a dialog open: wait for the next time')
  assert.deepEqual(reloads, [])
  page.d = doc({ build: 'b1' })
  // The app loads its new build its own way (from the list under a chat, lib/back.ts), given here.
  const own: number[] = []
  // The start kept on the phone (web/public/sw.js) is dropped first, or the reload would bring the old build back.
  const order: string[] = []
  t.after(put({ caches: { delete: async (name: string) => (order.push(`drop ${name}`), true) } }))
  assert.equal(await refreshIfBehind(ask('b2'), t0 + 240_000, () => void (own.push(1), order.push('reload'))), true)
  assert.deepEqual([reloads, own], [[], [1]])
  assert.deepEqual(order, ['drop impulse-pages-v1', 'reload'])
  assert.equal(await refreshIfBehind(ask('b3'), t0 + 400_000), false, 'already reloading')
})

// ---- Notifications --------------------------------------------------------------------------------------------------

/**
 * A browser with notifications. push.ts registers its worker once for the life of the page, so the registration is
 * one object for the whole file; what it answers is the current test's (`now`).
 */
const now = { log: [] as string[], current: null as ReturnType<typeof sub> | null, unsubscribeFails: false }
const toKey = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0)).buffer
const sub = (key: string) => ({
  endpoint: `https://push.example/${key}`,
  options: { applicationServerKey: toKey(key) },
  unsubscribe: async () => {
    now.log.push(`unsubscribe ${key}`)
    if (now.unsubscribeFails) throw new Error('already gone')
  },
  toJSON: () => ({ endpoint: `https://push.example/${key}` }),
})
const registration = {
  pushManager: {
    getSubscription: async () => now.current,
    subscribe: async (opts: { applicationServerKey: Uint8Array }) => {
      const key = btoa(String.fromCharCode(...opts.applicationServerKey)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      now.log.push(`subscribe ${key}`)
      return (now.current = sub(key))
    },
  },
}
function phoneWithPush(t: TestContext, o: { permission?: string; grant?: string; existing?: { key: string } | null; serverKey?: string | null; serverDown?: boolean; noRegistration?: boolean; unsubscribeFails?: boolean } = {}) {
  const log: string[] = []
  now.log = log
  now.unsubscribeFails = !!o.unsubscribeFails
  now.current = o.existing ? sub(o.existing.key) : null
  const Notification = { permission: o.permission ?? 'default', requestPermission: async () => (log.push('asked'), (Notification.permission = o.grant ?? 'granted')) }
  t.after(
    put({
      window: Object.assign(win(), { PushManager: {}, Notification }),
      Notification,
      navigator: { serviceWorker: { register: async (url: string) => (log.push(`register ${url}`), registration), getRegistration: async () => (o.noRegistration ? Promise.reject(new Error('blocked')) : registration) }, userAgent: '' },
      fetch: async (url: string, init?: RequestInit) => {
        log.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`)
        if (o.serverDown && url.endsWith('/push/unsubscribe')) throw new TypeError('fetch failed')
        return new Response(url.endsWith('/push/key') ? JSON.stringify({ key: o.serverKey === undefined ? 'BOrLKyMi' : o.serverKey }) : '{}', { status: 200 })
      },
    }),
  )
  return log
}

test('notifications: asked for after a tap, subscribed with the server’s key, and told to the server', async (t) => {
  const log = phoneWithPush(t)
  assert.equal(push.pushSupported(), true)
  assert.equal(push.pushState(), 'default')
  assert.equal(await push.turnOn(), 'granted')
  assert.deepEqual(log, ['asked', 'register /sw.js', 'GET /api/push/key', 'subscribe BOrLKyMi', 'POST /api/push/subscribe {"endpoint":"https://push.example/BOrLKyMi"}'])
  assert.equal(push.pushState(), 'granted')
  log.length = 0
  assert.equal(await push.subscribe(), true, 'again on the next open')
  assert.deepEqual(log, ['GET /api/push/key', 'POST /api/push/subscribe {"endpoint":"https://push.example/BOrLKyMi"}'], 'the same subscription, not a new one; the worker registered once')
})

test('a subscription made with an old key is replaced; no key on the server, or no permission, subscribes nothing', async (t) => {
  const log = phoneWithPush(t, { permission: 'granted', existing: { key: 'AAAAAAAA' } })
  assert.equal(await push.subscribe(), true)
  assert.deepEqual(log.filter((l) => !l.startsWith('GET') && !l.startsWith('POST')), ['unsubscribe AAAAAAAA', 'subscribe BOrLKyMi'])
  const none = phoneWithPush(t, { permission: 'granted', serverKey: null })
  assert.equal(await push.subscribe(), false)
  assert.ok(!none.some((l) => l.startsWith('subscribe')))
  const denied = phoneWithPush(t, { grant: 'denied' })
  assert.equal(await push.turnOn(), 'denied')
  assert.deepEqual(denied, ['asked'])
})

test('this browser stops getting notifications: the server is told, then the subscription ends', async (t) => {
  const log = phoneWithPush(t, { permission: 'granted', existing: { key: 'BOrLKyMi' } })
  await push.dropHere()
  assert.deepEqual(log, ['POST /api/push/unsubscribe {"endpoint":"https://push.example/BOrLKyMi"}', 'unsubscribe BOrLKyMi'])
  log.length = 0
  phoneWithPush(t, { permission: 'granted' })
  await push.dropHere()
})

test('an unreachable server, or a subscription already gone, still ends notifications here, quietly', async (t) => {
  const log = phoneWithPush(t, { permission: 'granted', existing: { key: 'BOrLKyMi' }, serverDown: true, unsubscribeFails: true })
  await push.dropHere()
  assert.deepEqual(log, ['POST /api/push/unsubscribe {"endpoint":"https://push.example/BOrLKyMi"}', 'unsubscribe BOrLKyMi'])
  const old = phoneWithPush(t, { permission: 'granted', existing: { key: 'AAAAAAAA' }, unsubscribeFails: true })
  assert.equal(await push.subscribe(), true, 'an old subscription that will not end is replaced all the same')
  assert.ok(old.includes('subscribe BOrLKyMi'))
  const blocked = phoneWithPush(t, { permission: 'granted', existing: { key: 'BOrLKyMi' }, noRegistration: true })
  await push.dropHere()
  assert.deepEqual(blocked, [], 'no worker to ask: nothing to end')
})

test('without notifications in the browser, nothing is asked and nothing breaks', async (t) => {
  t.after(put({ window: win(), navigator: { userAgent: '' } }))
  assert.equal(push.pushSupported(), false)
  assert.equal(push.pushState(), 'unsupported')
  assert.equal(await push.turnOn(), 'unsupported')
  assert.equal(await push.worker(), undefined)
  assert.equal(await push.subscribe(), false)
  await push.dropHere()
  put({ window: undefined })
  assert.equal(push.pushSupported(), false)
})

test('how to allow notifications after saying no, by device', () => {
  assert.match(push.howToAllow('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)'), /iPhone Settings app/)
  assert.match(push.howToAllow('Mozilla/5.0 (Linux; Android 14; Pixel 8)'), /App info/)
  assert.match(push.howToAllow('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), /left of the address bar/)
})

// ---- Small helpers -------------------------------------------------------------------------------------------------

test('a phone number as people write it, and class names merged as Tailwind reads them', () => {
  assert.equal(formatPhone('+917405323541'), '+91 74053 23541')
  assert.equal(formatPhone('+12052611117'), '+1 205 261 1117')
  assert.equal(formatPhone(null), '—')
  assert.equal(formatPhone(''), '—')
  assert.equal(formatPhone('not a number'), 'not a number')
  assert.equal(cn('p-2 text-sm', false, 'p-4', { hidden: false, block: true }), 'text-sm p-4 block')
})

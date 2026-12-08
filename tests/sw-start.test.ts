// The service worker keeps the start of the app on the phone (web/public/sw.js), so the installed app draws its list
// without waiting for the server, as WhatsApp does (owner, 2026-12-08). It is run here in a sandbox with a cache and
// a network that tests control. What it must never do: show one person's page to the next one to sign in, leave the
// app on a build whose files are gone, or answer anything but the start of the app from the phone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { PHONE_PAGES, listSettling, watchKeptList, workerHere } from '../web/src/lib/phonecopy.ts'
import { QueryClient } from '@tanstack/react-query'

const ORIGIN = 'https://app.impulse.you'
type Answer = { status?: number; body?: string; type?: string; html?: boolean; fail?: boolean }

function worker() {
  const stores = new Map<string, Map<string, Response>>()
  const open = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map())
    const m = stores.get(name)!
    const key = (r: Request | string) => (typeof r === 'string' ? new URL(r, ORIGIN).href : r.url)
    return {
      match: async (r: Request | string) => m.get(key(r))?.clone(),
      put: async (r: Request | string, res: Response) => void m.set(key(r), res),
    }
  }
  const caches = { open: async (n: string) => open(n), delete: async (n: string) => stores.delete(n), has: async (n: string) => stores.has(n) }
  const net = new Map<string, Answer>()
  const asked: string[] = []
  const fetch = async (r: Request | string) => {
    const url = typeof r === 'string' ? new URL(r, ORIGIN).href : r.url
    asked.push(new URL(url).pathname)
    const a = net.get(new URL(url).pathname) ?? { status: 404 }
    if (a.fail) throw new TypeError('offline')
    const res = new Response(a.status === 302 ? null : (a.body ?? ''), { status: a.status === 302 ? 200 : a.status ?? 200, headers: a.html === false ? { 'content-type': 'application/javascript' } : { 'content-type': 'text/html; charset=utf-8' } })
    // A navigation's redirect comes back to a worker as an opaque one: status 0, type opaqueredirect.
    if (a.status === 302) return { status: 0, type: 'opaqueredirect', ok: false, headers: new Headers(), clone() { return this } } as unknown as Response
    Object.defineProperty(res, 'type', { value: a.type ?? 'basic' })
    return res
  }
  const handlers: Record<string, (e: unknown) => void> = {}
  const self = { addEventListener: (k: string, f: (e: unknown) => void) => void (handlers[k] = f), location: new URL(ORIGIN), registration: {}, clients: {}, navigator: {}, skipWaiting() {} }
  vm.runInNewContext(readFileSync(new URL('../web/public/sw.js', import.meta.url), 'utf8'), { self, caches, fetch, Response, Request, Headers, URL, console, setTimeout, Promise })
  /** Dispatches a fetch the way a browser does; answers what the worker answered, or undefined when it let the browser fetch. */
  const go = async (path: string, o: { mode?: string; method?: string } = {}) => {
    let answered: Promise<Response> | undefined
    const waits: Array<Promise<unknown>> = []
    const request = new Request(ORIGIN + path, { method: o.method ?? 'GET' })
    Object.defineProperty(request, 'mode', { value: o.mode ?? 'navigate' })
    handlers.fetch!({ request, respondWith: (p: Promise<Response>) => void (answered = p), waitUntil: (p: Promise<unknown>) => void waits.push(p) })
    const res = answered ? await answered : undefined
    await Promise.all(waits)
    // What the worker does after answering (the refresh) is waited for, so each step sees the cache it left.
    await new Promise((r) => setTimeout(r, 5))
    return res
  }
  const kept = async (path: string) => (await (await caches.open(PHONE_PAGES)).match(path))?.text()
  return { go, net, asked, stores, kept }
}
const page = (who: string, build = 'b1') => `<!doctype html><meta name="impulse-build" content="${build}"><script type="module" src="/assets/index-${build}.js"></script><script id="boot">${who}</script>`

test('the start of the app is answered from the phone once kept, and kept fresh behind it', async () => {
  const w = worker()
  w.net.set('/chats', { body: page('Sam, list 1') })
  assert.match(await (await w.go('/chats'))!.text(), /list 1/, 'the first time, from the server')
  assert.equal(await w.kept('/chats'), page('Sam, list 1'))
  w.net.set('/chats', { body: page('Sam, list 2') })
  assert.match(await (await w.go('/chats'))!.text(), /list 1/, 'the next start draws at once from the phone')
  assert.equal(await w.kept('/chats'), page('Sam, list 2'), 'and the server’s answer is kept for the start after')
  w.net.set('/chats', { fail: true })
  assert.match(await (await w.go('/chats'))!.text(), /list 2/, 'with no network the kept page still opens')
  assert.equal(await w.kept('/chats'), page('Sam, list 2'))
})

test('only the start and the list are answered from the phone: a chat, Settings, the API and anything not a page go to the server', async () => {
  const w = worker()
  for (const p of ['/chat', '/chat/abc', '/settings', '/chats?x=1']) assert.equal(await w.go(p), undefined, p)
  assert.equal(await w.go('/api/me', { mode: 'cors' }), undefined)
  assert.equal(await w.go('/chats', { method: 'POST' }), undefined)
  assert.equal(w.stores.size, 0, 'nothing kept')
})

test('signing in, a redirect or any answer that is not a page drops what was kept: the next person never sees it', async () => {
  const w = worker()
  w.net.set('/', { body: page('Sam') })
  await w.go('/')
  assert.ok(await w.kept('/'))
  // Signed out elsewhere: the server sends the start to the sign-in page.
  w.net.set('/', { status: 302 })
  await w.go('/')
  assert.equal(await w.kept('/'), undefined, 'a redirect behind the kept page drops it')
  w.net.set('/', { body: page('Sam') })
  await w.go('/')
  assert.equal(await w.go('/signin'), undefined, 'the sign-in page itself comes from the server')
  assert.equal(await w.kept('/'), undefined, 'and opening it drops what was kept')
  w.net.set('/', { body: page('Sam') })
  await w.go('/')
  w.net.set('/', { status: 500 })
  await w.go('/')
  assert.equal(await w.kept('/'), undefined, 'an error is not kept, and drops the old copy')
})

test('signing in from any page, signing out and deleting the account drop what was kept before the server answers', async () => {
  for (const path of ['/api/auth/verify', '/api/auth/passkey/verify', '/api/auth/signout', '/api/me/delete']) {
    const w = worker()
    w.net.set('/chats', { body: page('Sam') })
    await w.go('/chats')
    let keptWhenAsked: string | undefined = 'not asked'
    w.net.set(path, { body: '{"ok":true}', html: false })
    const was = w.net.get(path)!
    // What the server sees: is the kept page already gone by then?
    w.net.set(path, new Proxy(was, { get: (t, k) => (k === 'body' ? (void w.kept('/chats').then((v) => (keptWhenAsked = v)), t.body) : (t as Record<string | symbol, unknown>)[k]) }))
    const r = await w.go(path, { method: 'POST', mode: 'cors' })
    assert.equal(r?.status, 200, `${path} still reaches the server`)
    assert.equal(await w.kept('/chats'), undefined, path)
    assert.equal(keptWhenAsked, undefined, `${path}: dropped before the request went out`)
  }
  // Any other request is left to the browser.
  const w = worker()
  assert.equal(await w.go('/api/chat/send', { method: 'POST', mode: 'cors' }), undefined)
  assert.equal(await w.go('/assets/index-b1.js', { mode: 'no-cors' }), undefined, 'the app’s files are left to the browser’s cache')
})

test('the app, the page and the worker name the kept pages the same way', () => {
  assert.match(readFileSync(new URL('../web/public/sw.js', import.meta.url), 'utf8'), new RegExp(`const PAGES = '${PHONE_PAGES}'`))
  // The page's own guard, for a file of its build that is gone, drops the same cache before it reloads.
  assert.match(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'), new RegExp(`caches\\.delete\\('${PHONE_PAGES}'\\)`))
})

test('at a start from the phone, a first tap waits until the server’s list is in; a start from the server never waits', async () => {
  const client = new QueryClient()
  const now = Date.now()
  watchKeptList(client, now - 1000, now)
  assert.equal(listSettling(), undefined, 'a page straight from the server')
  // Kept a few seconds only, and still within the list's own freshness: asked for again all the same.
  const recent = new QueryClient()
  recent.setQueryData(['chats'], { chats: ['old'] }, { updatedAt: now - 6000 })
  watchKeptList(recent, now - 6000, now)
  assert.equal(recent.getQueryState(['chats'])!.isInvalidated, true)
  await recent.fetchQuery({ queryKey: ['chats'], queryFn: async () => ({ chats: ['new'] }) })
  await listSettling()
  const madeAt = now - 86400_000
  client.setQueryData(['chats'], { chats: ['old'] }, { updatedAt: madeAt })
  watchKeptList(client, madeAt, now)
  const settling = listSettling()
  assert.ok(settling, 'kept: taps wait')
  let fetched = false
  await client.fetchQuery({ queryKey: ['chats'], queryFn: async () => (await new Promise((r) => setTimeout(r, 20)), (fetched = true), { chats: ['new'] }) })
  await settling
  assert.ok(fetched)
  assert.equal(listSettling(), undefined, 'the server’s list is in: taps open at once')
  // A failed refetch ends the wait too, rather than holding every tap.
  const again = new QueryClient()
  again.setQueryData(['chats'], { chats: ['old'] }, { updatedAt: madeAt })
  watchKeptList(again, madeAt, now)
  await again.fetchQuery({ queryKey: ['chats'], queryFn: async () => { throw new Error('offline') }, retry: false }).catch(() => {})
  await listSettling()
  assert.equal(listSettling(), undefined)
})

test('the worker keeps the start in the installed app; Safari on an iPhone has it removed; other browsers leave it be', () => {
  assert.equal(workerHere({ app: true, iphone: true }), 'start', 'the app on an iPhone’s Home Screen keeps its start')
  assert.equal(workerHere({ app: true, iphone: false }), 'start', 'and the installed app elsewhere')
  // Safari on an iPhone shows no Chat and gets no notifications, and stopped tinting its bars to the theme as it
  // changed while one ran there (owner, 2026-12-08). Its Home Screen app keeps a worker of its own.
  assert.equal(workerHere({ app: false, iphone: true }), 'remove')
  // Android's Chrome shares one worker with the installed app: removing it from a tab would stop the app's notifications.
  assert.equal(workerHere({ app: false, iphone: false }), 'leave')
})

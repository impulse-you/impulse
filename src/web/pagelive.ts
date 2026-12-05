// The stream a page people fill in holds open (GET /p/<id>/data/stream), over which it hears the moment anyone saves a
// change to it, so nothing asks on a timer. It needs no session: the page runs in a box with no origin and sends no
// cookie, so it is opened as an EventSource from anywhere (Access-Control-Allow-Origin *), and who may hear it is
// decided exactly as for a read (pages/store.ts access), when it opens and again on every change. A page turned
// private shuts out those who only had the link, at once.
//
// Across the copies of the server: every save, and every change to who may open or change a page, sends a NOTIFY
// on one channel naming the page (store.ts pageChanged). Each copy hears it on its one listening connection
// (db/listen.ts), whatever the number of pages and streams, reads the page once however many streams it holds for
// it, and sends each of them the page as it now is. A burst of changes while that read is under way is read once
// more after it, not once each.
//
// Kept alive by a comment every 20 s (the edge closes a connection silent for about 100 s). A stream also ends after
// about five minutes and the page's EventSource opens another, which spreads pages over the copies again after a
// deploy. Held streams are capped per page and per network on each copy. A copy that is stopping lets all of its
// streams go and takes no new ones.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type pg from 'pg'
import { route } from '../server.ts'
import { createListener, listener as copyListener } from '../db/listen.ts'
import { apiAllowed, ceilings, clientAddress, takeSlot } from '../safety/limits.ts'
import { access, PAGE_CHANNEL, pageAndData, SAY } from '../pages/store.ts'

interface Stream {
  res: ServerResponse
  pageId: string
  token: string | undefined
  /** The version and whether it may change the page, as this stream was last told. */
  v: number
  edit: boolean
  /** When this stream is ended so the page opens another. */
  until: number
  release: () => void
}

export interface PageHubOptions {
  heartbeatMs?: number
  /** How long a stream lasts before it is ended for the page to open another; up to a fifth more, spread at random. */
  maxAgeMs?: number
  /** The listening connection (tests make one of their own, as another copy). */
  connect?: () => pg.Client
}

/** How soon a page's EventSource opens its stream again once it is let go. */
const RETRY_MS = 1000
/** What may wait to be sent to one stream. A page is at most 64 KB; a reader this far behind is let go, and comes
 * back to the page as it is then. */
const MOST_BEHIND = 256 * 1024

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export type PageHub = ReturnType<typeof createPageHub>

/** One copy's page streams. The server has one (`pageHub`); tests make more, as copies. */
export function createPageHub(o: PageHubOptions = {}) {
  const heartbeatMs = o.heartbeatMs ?? num('IMPULSE_LIVE_HEARTBEAT_MS', 20_000)
  const maxAgeMs = o.maxAgeMs ?? num('IMPULSE_LIVE_MAX_AGE_MS', 5 * 60_000)
  const own = !!o.connect
  const listening = o.connect ? createListener({ connect: o.connect }) : copyListener
  let unsubscribe: (() => Promise<void>) | undefined
  const held = new Map<string, Set<Stream>>()
  /** Pages being read for their streams now, and those changed again meanwhile. */
  const reading = new Set<string>()
  const again = new Set<string>()
  let beat: NodeJS.Timeout | undefined
  let draining = false
  let closed = false

  function remove(s: Stream) {
    const set = held.get(s.pageId)
    if (!set?.delete(s)) return
    s.release()
    if (!set.size) held.delete(s.pageId)
  }
  function end(s: Stream) {
    remove(s)
    s.res.end()
  }

  type Found = Awaited<ReturnType<typeof pageAndData>>
  /** The page as each kind of stream is told it, made once for all of them: one may change it, the other not. */
  const told = (found: NonNullable<Found>) => {
    const made = new Map<boolean, string>()
    return (edit: boolean) => {
      let text = made.get(edit)
      if (!text) made.set(edit, (text = `data: ${JSON.stringify({ v: found.v, data: found.data ?? {}, edit })}\n\n`))
      return text
    }
  }

  /** Sends one stream the page as it now is, when that is news to it; lets it go when it may no longer open it. */
  function tell(s: Stream, found: Found, text: ((edit: boolean) => string) | undefined) {
    const may = found && access(found.page, s.token)
    if (!may || !text) {
      s.res.write('event: gone\ndata: {}\n\n')
      return end(s)
    }
    if (found.v <= s.v && may.edit === s.edit) return
    if (s.res.writableLength > MOST_BEHIND) return end(s)
    s.v = Math.max(s.v, found.v)
    s.edit = may.edit
    s.res.write(text(may.edit))
  }

  /** Reads a changed page once and tells every stream held for it here. */
  async function deliver(id: string) {
    if (!held.has(id)) return
    if (reading.has(id)) return void again.add(id)
    reading.add(id)
    try {
      do {
        again.delete(id)
        const found = await pageAndData(id)
        const text = found ? told(found) : undefined
        for (const s of [...(held.get(id) ?? [])]) tell(s, found, text)
      } while (again.has(id) && held.has(id))
    } finally {
      reading.delete(id)
      again.delete(id)
    }
  }
  const deliverSafely = (id: string) => void deliver(id).catch((err) => console.warn('[pagelive]', String(err).slice(0, 160)))

  /** Listens for changes, once. Changes made while they were not heard are not known: when the connection comes
   * back, every page held here is read again. */
  function listen(): Promise<void> {
    unsubscribe ??= listening.subscribe(PAGE_CHANNEL, (id) => deliverSafely(id), () => { for (const id of [...held.keys()]) deliverSafely(id) })
    return listening.ready()
  }

  /** Comments on every stream, and ends the old ones. */
  function heartbeat(now = Date.now()) {
    for (const set of [...held.values()]) for (const s of [...set]) {
      if (now >= s.until) end(s)
      else s.res.write(': \n\n')
    }
  }

  async function serve(req: IncomingMessage, res: ServerResponse, id: string, url: URL) {
    res.setHeader('access-control-allow-origin', '*')
    const refuse = (status: number, error: string) => void res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ error }))
    if (draining || closed) return refuse(503, SAY.offline)
    const from = clientAddress(req.headers, req.socket.remoteAddress)
    if (!apiAllowed(`page:${from}`)) return refuse(429, SAY.slow)
    const token = url.searchParams.get('t') ?? undefined
    // Listening first, then the read: a change saved in between is in what is read, or heard after it.
    try {
      await listen()
    } catch {
      return refuse(503, SAY.offline)
    }
    const found = await pageAndData(id)
    const may = found && access(found.page, token)
    if (!may) return refuse(404, SAY.gone)
    const byPage = takeSlot(`pagelive:page:${found.page.id}`, ceilings.pageStreamsPerPage())
    if (!byPage) return refuse(429, SAY.slow)
    const byNetwork = takeSlot(`pagelive:net:${from}`, ceilings.pageStreamsPerNetwork())
    if (!byNetwork) return (byPage(), refuse(429, SAY.slow))
    // A reader that left while this was being opened would never be heard to close: it holds nothing.
    if (res.destroyed || !res.socket || res.socket.destroyed) return (byPage(), byNetwork())
    const s: Stream = { res, pageId: found.page.id, token, v: -1, edit: !may.edit, until: Date.now() + maxAgeMs * (1 + Math.random() / 5), release: () => (byPage(), byNetwork()) }
    const set = held.get(s.pageId) ?? new Set<Stream>()
    set.add(s)
    held.set(s.pageId, set)
    req.socket.setNoDelay(true)
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' })
    res.on('close', () => remove(s))
    res.write(`retry: ${RETRY_MS}\n\n`)
    tell(s, found, told(found))
    if (!beat) {
      beat = setInterval(heartbeat, heartbeatMs)
      beat.unref?.()
    }
  }

  return {
    serve,
    deliver,
    heartbeat,
    /** How many streams this copy holds. */
    size: () => [...held.values()].reduce((n, set) => n + set.size, 0),
    /** The copy is stopping: every stream ends, and new ones are refused, so pages reconnect to another copy. */
    drain() {
      draining = true
      for (const set of [...held.values()]) for (const s of [...set]) end(s)
    },
    /** Ends everything, the listening connection too when it is this hub's own (tests, and the end of a process). */
    async close() {
      this.drain()
      closed = true
      clearInterval(beat)
      beat = undefined
      const off = unsubscribe
      unsubscribe = undefined
      await off?.()
      if (own) await listening.close()
    },
  }
}

/** This copy's page streams. */
export const pageHub = createPageHub()

route('GET', '/p/:id/data/stream', async (req, res, ctx) => {
  await pageHub.serve(req, res, ctx.params.id!, ctx.url)
})

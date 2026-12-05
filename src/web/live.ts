// Chat's live connection: one Server-Sent Events stream per signed-in tab (GET /api/chat/stream), over which the
// screen hears the moment one of its chats changes. It carries only which chat changed ("thread", "typing", "read",
// "list"), never what was said; the screen then asks for that chat through the routes it always used, which check
// who may see what. A stream is told "ready" once it is listening, and the screen asks for everything then, so a
// change made while it was away is never missed.
//
// Across the copies of the server: every write sends a small NOTIFY (db/changes.ts), and each copy keeps one
// connection of its own that LISTENs, whatever the number of screens, and passes each change to the streams it holds
// for the people it touches. A group's change names the group: each copy knows which groups the people it holds are
// in, loaded once when their first stream opens and again when they join or leave one.
//
// Kept alive by a comment every 20 s (the edge closes a connection silent for about 100 s). A stream also ends after
// about five minutes and the screen opens another: that is when a session that has expired is noticed, and it
// spreads screens over the copies again after a deploy. A copy that is stopping ends all of its streams and takes
// no new ones, so screens move to another copy.
//
// While a stream says a conversation is on screen (?open=1), the copy marks its person as looking (users.app_seen_at)
// at most every 30 s, on the comments, in one statement for all of them, so a message there simply appears and sends
// no notification.
// When the copy dies, the mark stops being renewed and runs out (OPEN_MS in gateway/adapters/app.ts).
import pg from 'pg'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { route, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { hashToken } from './tokens.ts'
import { need } from '../config.ts'
import { q } from '../db/pool.ts'
import { CHANNEL, decode } from '../db/changes.ts'
import { allow, ceilings, takeSlot } from '../safety/limits.ts'
import { IMPULSE } from './chatstate.ts'
import { SEEN_EVERY_MS } from '../gateway/adapters/app.ts'
import type { User } from '../db/repo.ts'

/** What a screen is told. */
export type LiveEvent = { t: 'ready' } | { t: 'list' } | { t: 'thread' | 'typing' | 'read'; id: string }

export const STREAM_PATH = '/api/chat/stream'

interface Stream {
  res: ServerResponse
  userId: string
  session: string
  open: boolean
  /** When this stream is ended so the screen opens a fresh one. */
  until: number
  release: () => void
}
interface Held {
  streams: Set<Stream>
  groups: Set<string>
  /** When this copy last marked the person as looking. */
  markedAt: number
}

export interface HubOptions {
  /** How often each stream gets a comment (and looking people are marked). */
  heartbeatMs?: number
  /** How long a stream lasts before it is ended for the screen to open another; up to a fifth more, spread at random. */
  maxAgeMs?: number
  /** How often a looking person is marked at most. */
  seenEveryMs?: number
  /** The listening connection (tests break it to see it come back). */
  connect?: () => pg.Client
}

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** The groups in the app a person is in. */
async function groupsOf(userId: string): Promise<string[]> {
  const rows = await q<{ id: string }>(`SELECT m.group_id AS id FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = $1 AND g.channel = 'app'`, [userId])
  return rows.map((r) => r.id)
}

export type Hub = ReturnType<typeof createHub>

/** One copy's streams and its listening connection. The server has one (`hub`); tests make several, as copies. */
export function createHub(o: HubOptions = {}) {
  const heartbeatMs = o.heartbeatMs ?? num('IMPULSE_LIVE_HEARTBEAT_MS', 20_000)
  const seenEveryMs = o.seenEveryMs ?? SEEN_EVERY_MS
  const maxAgeMs = o.maxAgeMs ?? num('IMPULSE_LIVE_MAX_AGE_MS', 5 * 60_000)
  const connect = o.connect ?? (() => new pg.Client({ connectionString: need('DATABASE_URL'), keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 10_000 }))
  const held = new Map<string, Held>()
  /** Who is held here in each group. */
  const members = new Map<string, Set<string>>()
  let listener: pg.Client | undefined
  /** The connection being made or in use; one that ended before it is no concern. */
  let current: pg.Client | undefined
  let listening: Promise<void> | undefined
  let retry: NodeJS.Timeout | undefined
  let failures = 0
  let beat: NodeJS.Timeout | undefined
  let draining = false
  let closed = false

  const write = (s: Stream, e: LiveEvent) => void s.res.write(`data: ${JSON.stringify(e)}\n\n`)
  const toPerson = (userId: string, e: LiveEvent) => {
    for (const s of held.get(userId)?.streams ?? []) write(s, e)
  }
  const toGroup = (groupId: string, e: LiveEvent) => {
    for (const userId of members.get(groupId) ?? []) toPerson(userId, e)
  }
  const toAll = (e: LiveEvent) => {
    for (const h of held.values()) for (const s of h.streams) write(s, e)
  }

  function setGroups(userId: string, h: Held, ids: string[]) {
    for (const g of h.groups) {
      const set = members.get(g)
      set?.delete(userId)
      if (set && !set.size) members.delete(g)
    }
    h.groups = new Set(ids)
    for (const g of ids) {
      const set = members.get(g) ?? new Set<string>()
      set.add(userId)
      members.set(g, set)
    }
  }

  function remove(s: Stream) {
    const h = held.get(s.userId)
    if (!h?.streams.delete(s)) return
    s.release()
    if (h.streams.size) return
    setGroups(s.userId, h, [])
    held.delete(s.userId)
  }
  function end(s: Stream) {
    remove(s)
    s.res.end()
  }

  /** Passes one change to the streams it touches. */
  async function deliver(payload: string) {
    const c = decode(payload)
    if (!c) return
    const thread = c.thread ?? IMPULSE
    if (c.what === 'x') {
      for (const h of [...held.values()]) for (const s of [...h.streams]) if (c.scope === 's' ? s.session === c.id : s.userId === c.id) end(s)
      return
    }
    if (c.scope === 'g') {
      if (c.what === 't' || c.what === 'y') toGroup(c.id, { t: c.what === 't' ? 'thread' : 'typing', id: c.id })
      return
    }
    if (c.scope !== 'u' || !held.has(c.id)) return
    if (c.what === 't') toPerson(c.id, { t: 'thread', id: thread })
    else if (c.what === 'y') toPerson(c.id, { t: 'typing', id: thread })
    else if (c.what === 'r') toPerson(c.id, { t: 'read', id: thread })
    else if (c.what === 'l') toPerson(c.id, { t: 'list' })
    else if (c.what === 'm') {
      const ids = await groupsOf(c.id).catch(() => undefined)
      const h = held.get(c.id)
      if (h && ids) setGroups(c.id, h, ids)
      toPerson(c.id, { t: 'list' })
    }
  }

  function listen(): Promise<void> {
    if (listening) return listening
    const client = connect()
    current = client
    const p = (async () => {
      client.on('notification', (n) => {
        if (n.channel === CHANNEL && n.payload) void deliver(n.payload).catch((err) => console.warn('[live]', String(err).slice(0, 160)))
      })
      client.on('error', () => lost(client))
      client.on('end', () => lost(client))
      await client.connect()
      await client.query(`LISTEN ${CHANNEL}`)
      listener = client
      // Changes made while this copy was not listening were never heard: every screen asks for everything again.
      if (failures) toAll({ t: 'ready' })
      failures = 0
    })()
    listening = p
    p.catch(() => lost(client))
    return p
  }
  function lost(client: pg.Client) {
    if (client !== current) return
    current = undefined
    listener = undefined
    listening = undefined
    void client.end().catch(() => {})
    if (closed) return
    failures++
    clearTimeout(retry)
    // Back again soon, then less often, while the database is away. Streams stay open meanwhile.
    if (held.size) retry = setTimeout(() => void listen().catch(() => {}), Math.min(30_000, 250 * 2 ** failures))
    retry?.unref?.()
  }

  /** Comments on every stream, ends the old ones, and marks who is looking at a conversation. */
  async function heartbeat(now = Date.now()) {
    const looking = new Set<string>()
    for (const h of [...held.values()]) {
      for (const s of [...h.streams]) {
        if (now >= s.until) end(s)
        else {
          s.res.write(': \n\n')
          if (s.open && now - h.markedAt >= seenEveryMs) {
            looking.add(s.userId)
            h.markedAt = now
          }
        }
      }
    }
    if (looking.size) await q(`UPDATE users SET app_seen_at = $2 WHERE id = ANY($1::text[])`, [[...looking], new Date(now)]).catch((err) => console.warn('[live] looking:', String(err).slice(0, 160)))
  }

  async function serve(req: IncomingMessage, res: ServerResponse, user: User | undefined, token: string | undefined, url: URL) {
    if (draining || closed) throw new AuthError('This server is restarting. Try again.', 503)
    if (!user || !token) throw new AuthError('Please sign in.', 401)
    // At most a few at once from one person on this copy (a tab each), and only so many opened a minute.
    const release = takeSlot(`live:${user.id}`, ceilings.liveStreamsPerPerson())
    if (!release) throw new AuthError('Too many open chats.', 429)
    let s: Stream | undefined
    try {
      if (!(await allow(`live:${user.id}`, ceilings.liveOpensPerMinute(), 60_000))) throw new AuthError('Too many requests. Please slow down.', 429)
      try {
        await listen()
      } catch {
        throw new AuthError('Live updates are resting. Try again.', 503)
      }
      // Two tabs opening at once share one entry: it is looked up again after the groups have been loaded.
      let h = held.get(user.id)
      if (!h) {
        const ids = await groupsOf(user.id)
        h = held.get(user.id)
        if (!h) {
          h = { streams: new Set<Stream>(), groups: new Set<string>(), markedAt: 0 }
          setGroups(user.id, h, ids)
          held.set(user.id, h)
        }
      }
      const open = url.searchParams.get('open') === '1'
      s = { res, userId: user.id, session: hashToken(token), open, until: Date.now() + maxAgeMs * (1 + Math.random() / 5), release }
      h.streams.add(s)
      if (open && Date.now() - h.markedAt >= seenEveryMs) {
        h.markedAt = Date.now()
        await q(`UPDATE users SET app_seen_at = now() WHERE id = $1`, [user.id])
      }
    } catch (err) {
      if (s) remove(s)
      else release()
      throw err
    }
    const stream = s
    req.socket.setNoDelay(true)
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' })
    res.on('close', () => remove(stream))
    write(stream, { t: 'ready' })
    if (!beat) {
      beat = setInterval(() => void heartbeat().catch((err) => console.warn('[live] beat:', String(err).slice(0, 160))), heartbeatMs)
      beat.unref?.()
    }
  }

  return {
    serve,
    deliver,
    heartbeat,
    /** How many streams this copy holds. */
    size: () => [...held.values()].reduce((n, h) => n + h.streams.size, 0),
    /** The copy is stopping: every stream ends, and new ones are refused, so screens reconnect to another copy. */
    drain() {
      draining = true
      for (const h of [...held.values()]) for (const s of [...h.streams]) end(s)
    },
    /** Ends everything, the listening connection too (tests, and the end of a process). */
    async close() {
      this.drain()
      closed = true
      clearInterval(beat)
      clearTimeout(retry)
      beat = undefined
      const c = current
      current = undefined
      listener = undefined
      listening = undefined
      await c?.end().catch(() => {})
    },
    /** The listening connection, for tests that break it. */
    listener: () => listener,
  }
}

/** This copy's hub. */
export const hub = createHub()

route('GET', STREAM_PATH, async (req, res, ctx: Ctx) => {
  await hub.serve(req, res, ctx.user, ctx.token, ctx.url)
})

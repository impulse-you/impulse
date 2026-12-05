// The one connection per copy that LISTENs, shared by everything on the copy that hears a NOTIFY: Chat's live
// streams (web/live.ts) and the workers waiting for jobs (worker.ts). One connection whatever the number of screens
// or workers, so a copy costs the database one more connection, not one per listener.
//
// LISTEN holds state on its connection, so it is made on the database's own address, never through a pooler that
// hands connections to other clients between transactions (config.ts databaseUrls). It is opened when the first channel is wanted and closed when
// the last one is let go. Lost (the database restarted, the network blinked), it comes back soon, then less often
// while the database stays away; once back, each listener is told, since what was sent meanwhile was never heard.
import pg from 'pg'
import { databaseUrls } from '../config.ts'
import { listenLost } from '../metrics.ts'
import { oneAtATime } from './serial.ts'

type Heard = (payload: string) => void
interface Sub { channel: string; heard: Heard; back?: () => void }

/** The keep-alive and time limits every listening connection has. */
export const listenConnection = () =>
  new pg.Client({ connectionString: databaseUrls().direct, keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 10_000 })

export type Listener = ReturnType<typeof createListener>

/** One listening connection. The app has one (`listener`); tests make more, as other copies, or break one. */
export function createListener(o: { connect?: () => pg.Client } = {}) {
  const connect = o.connect ?? listenConnection
  const subs = new Set<Sub>()
  let listener: pg.Client | undefined
  /** The connection being made or in use; one that ended before it is no concern. */
  let current: pg.Client | undefined
  let listening: Promise<void> | undefined
  let retry: NodeJS.Timeout | undefined
  let failures = 0
  /** Channels are taken and let go in the same moment by different callers: one statement at a time. */
  const inTurn = oneAtATime()

  const channels = () => new Set([...subs].map((s) => s.channel))

  function start(): Promise<void> {
    if (listening) return listening
    const client = connect()
    current = client
    const p = (async () => {
      client.on('notification', (n) => {
        for (const s of subs) {
          if (s.channel !== n.channel) continue
          try {
            s.heard(n.payload ?? '')
          } catch (err) {
            console.warn('[listen]', String(err).slice(0, 160))
          }
        }
      })
      client.on('error', () => lost(client))
      client.on('end', () => lost(client))
      await client.connect()
      for (const c of channels()) await client.query(`LISTEN ${c}`)
      listener = client
      const wasLost = failures > 0
      failures = 0
      if (wasLost) for (const s of subs) s.back?.()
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
    // Said once when it goes, not on every failed try to come back.
    if (failures === 0 && subs.size) {
      listenLost.inc()
      console.warn('[listen] the listening connection was lost; trying to listen again')
    }
    failures++
    clearTimeout(retry)
    retry = undefined
    if (!subs.size) return
    retry = setTimeout(() => void start().catch(() => {}), Math.min(30_000, 250 * 2 ** failures))
    retry.unref?.()
  }

  async function stop() {
    clearTimeout(retry)
    retry = undefined
    const c = current
    current = undefined
    listener = undefined
    listening = undefined
    failures = 0
    await c?.end().catch(() => {})
  }

  return {
    /**
     * Hears `channel` (a fixed name of lower-case letters and underscores) until the returned function is called.
     * `back` is called each time the connection returns after it was lost. Listening starts with `ready()`.
     */
    subscribe(channel: string, heard: Heard, back?: () => void): () => Promise<void> {
      if (!/^[a-z_]+$/.test(channel)) throw new Error(`not a channel name: ${channel}`)
      const isNew = !channels().has(channel)
      const s: Sub = { channel, heard, back }
      subs.add(s)
      // Already listening (or about to): this channel is added on that connection too, and `ready()` waits for it.
      if (isNew && listening && current) {
        const client = current
        listening = listening.then(async () => {
          await inTurn(() => client.query(`LISTEN ${channel}`))
        })
        listening.catch(() => lost(client))
      }
      return async () => {
        if (!subs.delete(s)) return
        if (!subs.size) return stop()
        const c = listener
        if (c && !channels().has(channel)) await inTurn(() => c.query(`UNLISTEN ${channel}`)).catch(() => {})
      }
    },
    /** Resolves once listening; rejects when the connection cannot be made (it is tried again meanwhile). */
    ready: start,
    /** The listening connection, while it is up (tests break it). */
    client: () => listener,
    /** Whether notifications are being heard now. */
    up: () => !!listener,
    /** Whether anything wants to hear them. */
    wanted: () => subs.size > 0,
    /** Lets every channel go and closes the connection. */
    async close() {
      subs.clear()
      await stop()
    },
  }
}

/** This copy's listening connection. */
export const listener = createListener()

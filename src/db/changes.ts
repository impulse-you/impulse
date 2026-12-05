// What changed in Chat, told to every copy of the server so the screens open on it hear at once (web/live.ts).
// Each change is a few characters naming who or which group it touches, never what was said: the copies pass it
// on as "this chat changed" and the screen asks for the chat as it always has, through the routes that check
// who may see what.
//
// A change is sent with Postgres NOTIFY on the channel below, after the write it describes has been made. Changes
// are gathered for one turn of the event loop and sent in one statement, the same one once, so a burst of writes
// (a turn storing several messages) costs one round trip. Sending is never awaited by the writer and never fails
// it: a change that is lost is put right when the screen next connects, which it does at least every few minutes.
import { beforeClose, q } from './pool.ts'

export const CHANNEL = 'chat_live'

/**
 * One change, as sent: `<what>|<scope>|<id>|<thread>`.
 *  - what: t (a thread changed), y (Impulse started or stopped working on a reply), r (read), l (the chats list
 *    changed), m (the person's groups changed), x (their session or account ended);
 *  - scope: u (one person, by id), g (an app group, by id: every member), s (one session, by its stored id);
 *  - thread: for one person, which of their chats ('' is their chat with Impulse).
 */
export interface Change {
  what: 't' | 'y' | 'r' | 'l' | 'm' | 'x'
  scope: 'u' | 'g' | 's'
  id: string
  thread?: string
}

const WHATS = new Set(['t', 'y', 'r', 'l', 'm', 'x'])
const SCOPES = new Set(['u', 'g', 's'])

export const encode = (c: Change) => `${c.what}|${c.scope}|${c.id}|${c.thread ?? ''}`

/** A change as sent, or nothing for anything else (a NOTIFY on this channel that is not ours). */
export function decode(payload: string): Change | undefined {
  const [what = '', scope = '', id = '', thread = '', ...rest] = payload.split('|')
  if (rest.length || !WHATS.has(what) || !SCOPES.has(scope) || !id || id.length > 100 || thread.length > 100) return undefined
  return { what, scope, id, ...(thread ? { thread } : {}) } as Change
}

const queued = new Set<string>()
let flushing: Promise<void> | undefined
let hooked = false

function flush(): Promise<void> {
  const list = [...queued]
  queued.clear()
  if (!list.length) return Promise.resolve()
  return q(`SELECT pg_notify($1, p) FROM unnest($2::text[]) AS p`, [CHANNEL, list])
    .then(() => {})
    .catch((err) => console.warn('[live] a change was not sent:', String(err?.message ?? err).slice(0, 160)))
}

/** Queues a change to be sent with the others of this turn. */
export function tell(c: Change): void {
  queued.add(encode(c))
  if (!hooked) {
    hooked = true
    // Changes still queued go out before the pool is closed (a test's end, a script's), never on a new pool after.
    beforeClose(sent)
  }
  schedule()
}

function schedule() {
  if (flushing) return
  flushing = new Promise<void>((resolve) => setImmediate(resolve)).then(flush).finally(() => {
    flushing = undefined
    // What was queued while the last batch was on its way goes in the next.
    if (queued.size) schedule()
  })
}

/** Resolves once everything queued so far has been sent (tests, and before the pool closes). */
export async function sent(): Promise<void> {
  while (flushing) await flushing
}

/** The changes Chat's writes make, by what they touch. */
export const changed = {
  /** Something in one person's own view of a chat: their chat with Impulse unless a group is named. */
  thread: (userId: string, thread?: string) => tell({ what: 't', scope: 'u', id: userId, ...(thread ? { thread } : {}) }),
  /** Something every member of an app group sees: a message, a reaction, its name or picture. */
  group: (groupId: string) => tell({ what: 't', scope: 'g', id: groupId }),
  /** A stored message, by the conversation it is in. */
  message: (m: { userId?: string | null; groupId?: string | null }) => (m.groupId ? changed.group(m.groupId) : m.userId ? changed.thread(m.userId) : undefined),
  /** Impulse started or stopped working on a reply, in one person's chat or a group's. */
  typing: (o: { userId?: string | null; groupId?: string | null }) =>
    o.groupId ? tell({ what: 'y', scope: 'g', id: o.groupId }) : o.userId ? tell({ what: 'y', scope: 'u', id: o.userId }) : undefined,
  /** The person read a chat, on one of their devices. */
  read: (userId: string, thread?: string) => tell({ what: 'r', scope: 'u', id: userId, ...(thread ? { thread } : {}) }),
  /** How the person keeps their chats changed: pinned, muted, archived, marked unread. */
  list: (userId: string) => tell({ what: 'l', scope: 'u', id: userId }),
  /** The person joined, started or left a group. */
  groups: (userId: string) => tell({ what: 'm', scope: 'u', id: userId }),
  /** A session was signed out (by its stored id), or an account deleted (by the person's id). */
  ended: (o: { session: string } | { userId: string }) => tell('session' in o ? { what: 'x', scope: 's', id: o.session } : { what: 'x', scope: 'u', id: o.userId }),
}

// The Android app opened signed in (issue #348). The first time, Impulse welcomes the person there: it is told
// once, as an event that wakes the agent, with whether notifications are on (so the welcome can say it reaches
// them when the app is closed, or offer to turn them on) and whether they have talked to Impulse before.
//
// "Once" is one statement: the account's native_app_at is set only where it was empty, and the event is made in
// the same transaction, so three calls at the same moment are one welcome and a crash between the two leaves
// neither. Someone still waiting for their place, or still on the profile form, is not marked: they are welcomed
// when they are in.
import { json, route, body } from '../server.ts'
import { AuthError } from './auth.ts'
import { ensureAppIdentity } from './chat.ts'
import { tx } from '../db/pool.ts'
import { events } from '../db/repo.ts'

route('POST', '/api/me/app-opened', async (_req, res, ctx) => {
  const u = ctx.user
  if (!u) throw new AuthError('Please sign in.', 401)
  if (u.status !== 'active' || !u.name || u.nativeAppAt) return json(res, 200, { ok: true })
  // One of three words, whatever was sent: it goes into what the agent reads.
  const said = body<{ notifications?: unknown }>(ctx).notifications
  const notifications = said === 'on' || said === 'unavailable' ? said : 'off'
  await ensureAppIdentity(u.id)
  await tx(async (c) => {
    const first = await c.query(`UPDATE users SET native_app_at = now() WHERE id = $1 AND native_app_at IS NULL RETURNING id`, [u.id])
    if (!first.rowCount) return
    await c.query(`INSERT INTO events (id, user_id, kind, payload) VALUES (gen_random_uuid()::text, $1, 'app_joined', $2)`, [u.id, JSON.stringify({ channel: 'app', notifications, before: !!u.lastUserMsgAt })])
    await events.wake(u.id, undefined, 0, c)
  })
  json(res, 200, { ok: true })
})

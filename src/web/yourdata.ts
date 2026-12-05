// What Impulse keeps about the person, shown to them and theirs to remove: every reminder and routine it
// has scheduled. Each route answers for the signed-in person's own things only; another person's id is
// answered as not found, the same as one that never existed.
import { route, json, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { schedules, type User } from '../db/repo.ts'
import { listSchedules } from '../schedule/list.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

route('GET', '/api/schedules', async (_req, res, ctx) => {
  json(res, 200, { schedules: await listSchedules(me(ctx)) })
})

// Stopped the same way as when they ask in chat (cancel_schedule): it never goes off again.
route('DELETE', '/api/schedules/:id', async (_req, res, ctx) => {
  if (!(await schedules.cancel(me(ctx).id, ctx.params.id!))) return json(res, 404, { error: 'That reminder isn’t here any more.' })
  json(res, 200, { ok: true })
})

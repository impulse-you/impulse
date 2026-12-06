// What Impulse keeps about the person, shown to them and theirs to remove: every reminder and routine it
// has scheduled, and what it remembers about them and the house rules it follows. All of it, and more, is in the
// data export (src/export/), downloaded from /settings/export. Each route answers for the signed-in person's own things only; another person's id is answered as
// not found, the same as one that never existed.
import { route, json, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { memory, schedules, type User } from '../db/repo.ts'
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

/**
 * Notes Impulse keeps for itself are not listed: what it noticed in connected accounts (observations, cleared
 * with "Delete imported data") and how to get around a website (howto). Every other kind is, including any kind
 * added later, so nothing it remembers about them is hidden by being new.
 */
export const UNLISTED_NOTES = new Set(['observation', 'howto'])

export async function listNotes(userId: string) {
  const all = await memory.all(userId)
  return { notes: all.filter((n) => !UNLISTED_NOTES.has(n.kind)), observed: all.filter((n) => n.kind === 'observation').length }
}

route('GET', '/api/memories', async (_req, res, ctx) => {
  json(res, 200, await listNotes(me(ctx).id))
})

// Forgotten the same way as when they ask in chat (update_memory with forget).
route('DELETE', '/api/memories/:id', async (_req, res, ctx) => {
  if (!(await memory.forget(me(ctx).id, ctx.params.id!))) return json(res, 404, { error: 'That note isn’t here any more.' })
  json(res, 200, { ok: true })
})

/** Where a note came from, in words: "you or Impulse in chat", or the connected account it was read from. */
export function fromWords(source: string | null): string {
  if (!source) return 'you or Impulse in chat'
  const [service, , ...account] = source.split(':')
  return `read from your ${service === 'google' ? 'Google' : service} account${account.length ? ` ${account.join(':')}` : ''}`
}

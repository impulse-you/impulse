// What Impulse keeps about the person, shown to them and theirs to remove: every reminder and routine it has
// scheduled. What it remembers is not listed in Settings (as Instinct has no such page): they ask Impulse, which
// answers in chat (what_i_know) and forgets on request, and all of it is in the data export (src/export/),
// downloaded from /settings/export. Each route answers for the signed-in person's own things only; another
// person's id is answered as not found, the same as one that never existed.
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

/**
 * Where a note came from, in words: "you or Impulse in chat", the connected account it was read from, or for an
 * observation, the account it was noticed in. An observation keeps its account's provider as its subject
 * ("google"; "history" for the oldest, which came from Google too) and no source.
 */
export function fromWords(source: string | null, note: { kind?: string; subject?: string | null } = {}): string {
  if (!source && note.kind === 'observation') {
    const p = note.subject === 'history' || !note.subject ? 'google' : note.subject
    return `noticed in your ${p === 'google' ? 'Google' : p.charAt(0).toUpperCase() + p.slice(1)} account`
  }
  if (!source) return 'you or Impulse in chat'
  const [service, , ...account] = source.split(':')
  return `read from your ${service === 'google' ? 'Google' : service} account${account.length ? ` ${account.join(':')}` : ''}`
}

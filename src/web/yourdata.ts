// What Impulse keeps about the person, shown to them and theirs to remove: every reminder and routine it
// has scheduled, and what it remembers about them and the house rules it follows. All of it, and more, is in the
// data export (src/export/), downloaded from /settings/export. Each route answers for the signed-in person's own things only; another person's id is answered as
// not found, the same as one that never existed.
import { route, json, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { and, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { memoryNotes } from '../db/schema.ts'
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
 * with "Delete imported data") and how to get around a website (howto). Nor is the profile (memory/profile.ts):
 * it is written for the agent, in the third person with its own tags, and reads badly as a note (the owner,
 * 2026-12-07). The person reads it in their export (what-impulse-knows/about-you.md), and "Delete imported data"
 * still removes it. Nor is the summary an old read of a Google account wrote: nothing writes one now, and the
 * cleanup deletes those left. Every other kind is listed, including any kind added later, so nothing it remembers
 * about them is hidden by being new.
 */
export const UNLISTED_NOTES = new Set(['observation', 'howto', 'summary', 'profile'])

export async function listNotes(userId: string) {
  const all = await memory.all(userId)
  return { notes: all.filter((n) => !UNLISTED_NOTES.has(n.kind)), observed: all.filter((n) => n.kind === 'observation').length }
}

route('GET', '/api/memories', async (_req, res, ctx) => {
  json(res, 200, await listNotes(me(ctx).id))
})

// Forgotten the same way as when they ask in chat (update_memory with forget).
// Only what the page lists can be deleted from it: an id of an unlisted note (the profile, an observation) is
// answered as not found, so nothing hidden is removed by a stray request.
route('DELETE', '/api/memories/:id', async (_req, res, ctx) => {
  const u = me(ctx)
  const [n] = await orm().select({ kind: memoryNotes.kind }).from(memoryNotes).where(and(eq(memoryNotes.id, ctx.params.id!), eq(memoryNotes.userId, u.id)))
  if (!n || UNLISTED_NOTES.has(n.kind) || !(await memory.forget(u.id, ctx.params.id!))) return json(res, 404, { error: 'That note isn’t here any more.' })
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

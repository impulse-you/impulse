// Account changes and deletion (R14.4, R14.5). Deleting an account erases
// what Impulse holds about the person: messages, memory, vault, connections,
// pages, files and the browser profile; the row stays only as a tombstone so
// the phone number can sign up again.
import { and, eq, notInArray, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { pages } from '../pages/pages.ts'
import { deleteObject, deletePrefix } from '../storage/r2.ts'
import { PgSandboxRegistry, users, type UserFields } from '../db/repo.ts'
import { config } from '../config.ts'
import { e2b, hasMachines } from '../computer/machines.ts'

export async function deleteImportedData(userId: string) {
  await orm().delete(t.memoryNotes).where(and(eq(t.memoryNotes.userId, userId), eq(t.memoryNotes.kind, 'observation')))
  await orm().delete(t.connectors).where(eq(t.connectors.userId, userId))
}

export async function deleteAccount(userId: string) {
  for (const key of await pages.keys(userId)) await deleteObject(key).catch(() => {})
  await deleteObject(`profiles/${userId}.tgz`).catch(() => {})
  // Every file the person ever sent (photos, documents, voice notes, mail attachments).
  if (config.r2.bucket) await deletePrefix(`inbound/${userId}/`).catch((err) => console.error('[delete] attachments', err))
  // Destroy the person's sandboxes (browser, computer, forks) at E2B. One whose kill failed is still running, so
  // it keeps a row under the person, and the sweep (computer/machines.ts) kills it later: nothing protects the
  // sandboxes of a deleted account. If it all fails, every row is kept.
  const registry = new PgSandboxRegistry()
  const known = await registry.all(userId)
  const alive = hasMachines() ? await e2b().destroyAll(userId, known).catch((err) => (console.error('[delete] sandboxes', err), known)) : []
  for (const id of alive) await registry.remember(id, userId)
  const db = orm()
  await db.delete(t.messages).where(eq(t.messages.userId, userId))
  await db.delete(t.questions).where(eq(t.questions.userId, userId))
  await db.delete(t.events).where(eq(t.events.userId, userId))
  await db.delete(t.jobs).where(eq(t.jobs.userId, userId))
  await db.delete(t.secureLinks).where(eq(t.secureLinks.userId, userId))
  await db.delete(t.sandboxes).where(alive.length ? and(eq(t.sandboxes.userId, userId), notInArray(t.sandboxes.id, alive)) : eq(t.sandboxes.userId, userId))
  await db.delete(t.spend).where(eq(t.spend.userId, userId))
  await db.delete(t.identities).where(eq(t.identities.userId, userId))
  await db.delete(t.sessions).where(eq(t.sessions.userId, userId))
  await db.delete(t.vaultItems).where(eq(t.vaultItems.userId, userId))
  await db.delete(t.tasks).where(eq(t.tasks.userId, userId))
  await db.delete(t.openLoops).where(eq(t.openLoops.userId, userId))
  await db.delete(t.schedules).where(eq(t.schedules.userId, userId))
  await db.delete(t.pages).where(eq(t.pages.userId, userId))
  await db.delete(t.memoryNotes).where(eq(t.memoryNotes.userId, userId))
  await db.delete(t.connectors).where(eq(t.connectors.userId, userId))
  await db
    .update(t.users)
    .set({ status: 'deleted', phone: sql`'deleted:' || ${t.users.id}`, name: null, email: null, birthDate: null, gender: null, agentEmail: null })
    .where(eq(t.users.id, userId))
}

export async function updateAccount(userId: string, f: { name?: string; trainingOptIn?: boolean; connectionsOn?: boolean; timeZone?: string; autopayLimit?: number }) {
  const set: UserFields = {}
  if (f.name !== undefined) {
    if (!f.name.trim()) throw new Error('Name cannot be empty.')
    set.name = f.name.trim()
  }
  if (f.trainingOptIn !== undefined) set.trainingOptIn = !!f.trainingOptIn
  if (f.connectionsOn !== undefined) set.connectionsOn = !!f.connectionsOn
  if (f.timeZone) set.timeZone = f.timeZone
  if (f.autopayLimit !== undefined) {
    const n = Math.floor(Number(f.autopayLimit))
    if (!(n >= 0 && n <= 100_000)) throw new Error('Enter a limit between 0 and 100,000.')
    set.autopayLimit = n
  }
  if (Object.keys(set).length) await users.update(userId, set)
}

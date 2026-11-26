// Account changes and deletion (R14.4, R14.5). Deleting an account erases
// what Impulse holds about the person: messages, memory, vault, connections,
// pages, files and the browser profile; the row stays only as a tombstone so
// the phone number can sign up again.
import { q } from '../db/pool.ts'
import { deleteObject } from '../storage/r2.ts'
import { users } from '../db/repo.ts'
import { config } from '../config.ts'

export async function deleteImportedData(userId: string) {
  await q(`DELETE FROM memory_notes WHERE user_id = $1 AND kind = 'observation'`, [userId])
  await q(`DELETE FROM connectors WHERE user_id = $1`, [userId])
}

export async function deleteAccount(userId: string) {
  const pages = await q<{ r2_key: string }>(`SELECT r2_key FROM pages WHERE user_id = $1`, [userId])
  for (const p of pages) await deleteObject(p.r2_key).catch(() => {})
  await deleteObject(`profiles/${userId}.tgz`).catch(() => {})
  // Destroy the person's sandboxes (browser, computer, forks) at E2B.
  if (config.e2bKey) {
    const { Sandbox } = await import('e2b')
    for (const s of await q<{ id: string }>(`SELECT id FROM sandboxes WHERE user_id = $1`, [userId])) {
      await Sandbox.kill(s.id, { apiKey: config.e2bKey }).catch(() => false)
    }
  }
  for (const t of ['messages', 'questions', 'events', 'jobs', 'secure_links', 'sandboxes', 'spend']) {
    await q(`DELETE FROM ${t} WHERE user_id = $1`, [userId]).catch(() => {})
  }
  for (const t of ['identities', 'sessions', 'vault_items', 'tasks', 'schedules', 'pages', 'memory_notes', 'connectors']) {
    await q(`DELETE FROM ${t} WHERE user_id = $1`, [userId])
  }
  await q(
    `UPDATE users SET status = 'deleted', phone = 'deleted:' || id, name = NULL, email = NULL, birth_date = NULL, gender = NULL, agent_email = NULL WHERE id = $1`,
    [userId],
  )
}

export async function updateAccount(userId: string, f: { name?: string; trainingOptIn?: boolean; connectionsOn?: boolean; timeZone?: string }) {
  const set: Parameters<typeof users.update>[1] = {}
  if (f.name !== undefined) {
    if (!f.name.trim()) throw new Error('Name cannot be empty.')
    set.name = f.name.trim()
  }
  if (f.trainingOptIn !== undefined) set.training_opt_in = !!f.trainingOptIn
  if (f.connectionsOn !== undefined) set.connections_on = !!f.connectionsOn
  if (f.timeZone) set.time_zone = f.timeZone
  if (Object.keys(set).length) await users.update(userId, set)
}

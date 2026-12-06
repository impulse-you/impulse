// Accounts deleted before deletion erased everything still hold rows and stored files: connections, agent
// messages, passkeys, links, and files outside the one folder erased then. This finds what is left and erases it
// the way deleting an account does now (eraseAccount in ./account.ts). Running it again finds nothing more. The
// tombstone row itself is left as it is. scripts/cleanup-deleted-accounts.ts runs it.
import { q } from '../db/pool.ts'
import { config } from '../config.ts'
import { listKeys } from '../storage/r2.ts'
import { eraseAccount, PERSON_FOLDERS } from './account.ts'
import { threadsOf } from '../gateway/intake.ts'
import { personKey } from '../improve/cases.ts'

export interface LeftBehind {
  accounts: number
  /** Rows still naming a deleted account, by table and column. */
  rows: Record<string, number>
  /** Stored files still kept for a deleted account, by folder. */
  files: Record<string, number>
}

const deletedIds = async () => (await q<{ id: string }>(`SELECT id FROM users WHERE status = 'deleted' ORDER BY created_at`)).map((r) => r.id)

/** What deleted accounts still hold. Every column that names a person is looked at, as the deletion test does. */
export async function leftBehind(): Promise<LeftBehind> {
  const ids = await deletedIds()
  const rows: Record<string, number> = {}
  const files: Record<string, number> = {}
  if (!ids.length) return { accounts: 0, rows, files }
  const columns = await q<{ table_name: string; column_name: string }>(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('user_id', 'from_user_id', 'to_user_id', 'owner_id') ORDER BY 1, 2`)
  for (const c of columns) {
    const [r] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM "${c.table_name}" WHERE "${c.column_name}" = ANY($1)`, [ids])
    if (r!.n) rows[`${c.table_name}.${c.column_name}`] = r!.n
  }
  // What other people's assistants were told, still carrying a deleted account's id.
  const [named] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM events WHERE payload->>'fromUserId' = ANY($1) OR payload->>'byUserId' = ANY($1)`, [ids])
  if (named!.n) rows['events naming them'] = named!.n
  // Cases kept to help improve Impulse, found by each person's key.
  const keys = ids.map(personKey).filter(Boolean)
  const [cases] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM learning_cases WHERE person = ANY($1)`, [keys])
  if (cases!.n) rows['learning cases'] = cases!.n
  // Messages from their chats still waiting to be handled, kept under the chat rather than their id.
  const ids2 = await q<{ channel: string; externalId: string; agentAddr: string | null; bsuid: string | null }>(`SELECT channel, external_id AS "externalId", agent_addr AS "agentAddr", bsuid FROM identities WHERE user_id = ANY($1)`, [ids])
  const [waiting] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE kind = 'inbound' AND done_at IS NULL AND user_id = ANY($1::text[])`, [threadsOf(ids2)])
  if (waiting!.n) rows['messages waiting to be handled'] = waiting!.n
  if (config.r2.bucket) {
    for (const id of ids) {
      for (const folder of [...PERSON_FOLDERS, 'profiles']) {
        const n = (await listKeys(folder === 'profiles' ? `profiles/${id}.tgz` : `${folder}/${id}/`)).length
        if (n) files[folder] = (files[folder] ?? 0) + n
      }
    }
    // Files someone sent them are kept under the sender's folder, found by the message that carried them.
    const [sent] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM agent_messages WHERE to_user_id = ANY($1) AND file_key IS NOT NULL`, [ids])
    if (sent!.n) files['shared, sent to them'] = sent!.n
  }
  return { accounts: ids.length, rows, files }
}

/** Says what deleted accounts still hold and, with `apply`, erases it one account at a time. */
export async function cleanupDeleted(apply: boolean): Promise<{ found: LeftBehind; left?: LeftBehind }> {
  const found = await leftBehind()
  if (!apply) return { found }
  // One whose stored files cannot be cleared now is left for the next run; the rest are still erased.
  for (const id of await deletedIds()) await eraseAccount(id).catch((err) => console.error('[cleanup] an account is not fully erased:', err instanceof Error ? err.message : 'unknown'))
  return { found, left: await leftBehind() }
}

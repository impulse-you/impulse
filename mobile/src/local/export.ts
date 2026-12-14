// A copy of everything Impulse keeps on this phone, in one file the person saves wherever they like (the share sheet),
// and the way back: restoring that file on a new phone. With no account, this is how a person moves phones. The
// copy holds what Impulse knows and the conversation; never a token, a key or the model, which are each phone's own.
import { Directory, File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { db } from './db/sql'
import { cancelNotify } from '@/lib/notify'
import { schedules } from './db/repo'
import { armReminders } from './reminders'
import { route } from './routes'

/** The tables a copy carries, and the columns it may restore into each. */
const TABLES: Record<string, string[]> = {
  profile: ['id', 'name', 'phone', 'email', 'time_zone', 'brief_hour', 'trusted_on', 'created_at'],
  messages: ['id', 'cid', 'at', 'sender', 'kind', 'text', 'files', 'audio', 'card', 'reply', 'reactions', 'topic_id', 'read_at'],
  topics: ['id', 'root_id', 'name', 'created_at'],
  notes: ['id', 'kind', 'subject', 'text', 'basis', 'source', 'created_at', 'updated_at'],
  schedules: ['id', 'what', 'words', 'set_by', 'at', 'cron', 'next_at', 'done_at', 'created_at'],
  tasks: ['id', 'title', 'goal', 'kind', 'status', 'why', 'offer', 'result', 'waiting_for', 'steps', 'updates', 'created_at', 'updated_at'],
  summary: ['id', 'text', 'upto'],
}
export const COPY_VERSION = 1

export interface Copy { impulse: 'copy'; version: number; at: string; tables: Record<string, Array<Record<string, unknown>>> }

export async function makeCopy(): Promise<Copy> {
  const tables: Copy['tables'] = {}
  for (const [t, cols] of Object.entries(TABLES)) tables[t] = await db().all(`select ${cols.join(', ')} from ${t}`)
  return { impulse: 'copy', version: COPY_VERSION, at: new Date().toISOString(), tables }
}

/** What a task that was under way on the other phone came to: its place there does not travel in a copy. */
export const MOVED = 'This was under way on your other phone. Ask me again here and I will carry on.'

/**
 * Takes a copy back in place of what is here. Checks its shape first, and changes nothing unless all of it fits.
 * This phone's reminders are taken back from its notifications and the copy's are handed to them, and work that was
 * under way on the other phone is ended with a line saying so, since where it had got to stayed there.
 */
export async function restoreCopy(c: unknown): Promise<number> {
  const copy = c as Partial<Copy>
  if (copy?.impulse !== 'copy' || copy.version !== COPY_VERSION || !copy.tables || typeof copy.tables !== 'object') throw new Error('That file is not a copy of Impulse from this version of the app.')
  let rows = 0
  const before = await schedules.active()
  await db().tx(async () => {
    for (const [t, cols] of Object.entries(TABLES)) {
      const list = copy.tables![t]
      if (!Array.isArray(list)) continue
      await db().run(`delete from ${t}`)
      for (const r of list) {
        const values = cols.map((c) => (r[c] === undefined ? null : (r[c] as string | number | null)))
        await db().run(`insert into ${t} (${cols.join(', ')}) values (${cols.map(() => '?').join(', ')})`, values)
        rows++
      }
    }
    await db().run("update tasks set status = 'failed', result = ?, waiting_for = null where status in ('running', 'waiting_on_user')", [MOVED])
  })
  for (const s of before) await cancelNotify(s.notification)
  await armReminders()
  return rows
}

route('POST', /^\/me\/copy$/, async () => {
  const dir = new Directory(Paths.cache, 'copies')
  if (!dir.exists) dir.create({ intermediates: true })
  // Named by the person's own date, not the UTC one, so a copy saved late in the evening carries that day.
  const d = new Date()
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const file = new File(dir, `impulse-${day}.json`)
  file.write(JSON.stringify(await makeCopy()))
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'Save a copy of Impulse' })
  return { status: 200, body: { saved: true } }
})

route('POST', /^\/me\/restore$/, async ({ body }) => {
  const uri = typeof body.uri === 'string' ? body.uri : ''
  if (!uri) return { status: 400, body: { error: 'Choose a copy to restore.' } }
  try {
    const rows = await restoreCopy(JSON.parse(await new File(uri).text()))
    return { status: 200, body: { rows } }
  } catch (e) {
    return { status: 400, body: { error: e instanceof Error ? e.message : 'That copy could not be read.' } }
  }
})

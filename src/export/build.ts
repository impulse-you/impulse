// Builds one person's data export: a zip of readable files laid out as Instinct's export is, written to a temp
// file (storage needs the exact size up front), uploaded to exports/<userId>/<exportId>.zip, and the export's row
// marked ready with its size and when it expires, all at once. Building the same export again builds it afresh
// and replaces its file, so a job run twice, or scripts/export-person.ts, is safe.
//
// buildExport is the direct entry point (scripts/export-person.ts calls it). It sends nothing; the export job
// (flow.ts) tells the person, once.
import { createReadStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { q } from '../db/pool.ts'
import { changed } from '../db/changes.ts'
import { memory, users } from '../db/repo.ts'
import { exportKey } from '../storage/keys.ts'
import { deleteObject, getObject, listObjects, putStream } from '../storage/r2.ts'
import { unseal } from '../vault/kms.ts'
import { exportsBuilt } from '../metrics.ts'
import { entryName, ZipWriter } from './zip.ts'
import { clock } from './md.ts'
import { accountFiles } from './account.ts'
import { Conversation, fill, shortIds, type Att, type FileFate } from './conversation.ts'
import { aboutYouMd, timelineMd } from './knows.ts'
import { activityFiles, connectionFiles, memoryCsv, ordersCsv, pageFiles, peopleFiles, taskFiles } from './tables.ts'
import { readmeMd } from './readme.ts'
import { working } from './words.ts'

/** How long a ready export can be downloaded. */
export const EXPORT_DAYS = 7
export const EXPORT_TTL_MS = EXPORT_DAYS * 86400_000

export interface Built {
  key: string
  size: number
  /** Every file in the zip. */
  files: string[]
  /** Conversation files left out for size, and those no longer kept. */
  left: number
  gone: number
  /** True when this build made the export ready for the first time (the person is told only then). */
  first: boolean
}

export interface BuildOptions {
  /** Says the job is still alive; called between parts and files. */
  beat?: () => Promise<void>
  /** Smaller caps, for tests. */
  caps?: { maxBytes?: number; maxEntries?: number }
  /** Room kept for the README and the zip's directory (tests set a small one with small caps). */
  room?: number
}

/**
 * Where a file goes in the zip: the README at the top, the lists (CSV) in lists/, what is read as text in to-read/,
 * and the files themselves (from the conversation, the pages) in files/, as named where they are made.
 */
export function place(name: string): string {
  if (name === 'README.md' || name.startsWith('files/')) return name
  return name.endsWith('.csv') ? `lists/${name}` : `to-read/${name}`
}

/** Room kept for the README and the zip's directory once the files are in. */
const README_ROOM = 256 * 1024

export async function buildExport(userId: string, exportId: string, now = new Date(), o: BuildOptions = {}): Promise<Built> {
  const beat = o.beat ?? (async () => {})
  const dir = await mkdtemp(join(tmpdir(), 'impulse-export-'))
  const path = join(dir, 'export.zip')
  try {
    const [row] = await q<{ id: string }>(`SELECT id FROM exports WHERE id = $1 AND user_id = $2`, [exportId, userId])
    if (!row) throw new Error('no such export')
    const u = await users.byId(userId)
    if (!u || u.status === 'deleted') throw new Error('the account is gone')
    const c = clock(u.timeZone)
    const zip = await ZipWriter.open(path, o.caps)
    const files: string[] = []
    const put = async (name: string, content: string | Uint8Array) => {
      const p = place(name)
      await zip.add(p, content, { must: true, at: now, ...(typeof content === 'string' ? {} : { store: true }) })
      files.push(p)
    }
    let built: { size: number }
    try {
      const conv = new Conversation(u, c)
      const history = await conv.history(beat)
      // Files of theirs that no message carries: what Impulse made for them (a picture, a file from a task) or saved
      // for them (a file from their mail, one a trusted person sent). Screenshots taken while working are left out
      // (the README says so): the ones sent to them are in the conversation already.
      for (const prefix of ['files', 'images']) {
        for (const o of await listObjects(`${prefix}/${u.id}/`)) conv.extra(o.key, o.at)
      }

      const notes = await memory.all(u.id)
      // Working text Impulse wrote for itself is made fit to read, naming files as they sit in the zip (words.ts).
      const w = (s: string) => working(s, (k) => conv.nameOf(k))
      // Prose as text, every list as a CSV (tables.ts), each file named for what a person thinks of.
      await put('about-you.md', await aboutYouMd(u.id, notes, w))
      for (const [month, text] of await timelineMd(u.id, c, w)) await put(`timeline/${month}.md`, text)
      for (const f of await accountFiles(u, c, conv.use, now)) await put(f.path, f.content)
      await put('what-impulse-remembers.csv', await memoryCsv(u.id, notes, c, w))
      for (const f of await taskFiles(u, c, w)) await put(f.path, f.content)
      await put('purchases-and-bookings.csv', await ordersCsv(u, c))
      for (const f of await peopleFiles(u, c)) await put(f.path, f.content)
      for (const f of await activityFiles(u, c, conv.monthly, conv.callMinutes, w)) await put(f.path, f.content)
      for (const f of await pageFiles(u, c)) await put(f.path, f.content)
      for (const f of await connectionFiles(u, c)) await put(f.path, f.content)
      await beat()

      // The files from the conversations, newest first, until the size limit. What is left over is left out,
      // and the conversation and the README say so. Room is kept for the conversation itself and the README.
      const keep = Buffer.byteLength(history) + conv.atts.length * 200 + (o.room ?? README_ROOM)
      const fate = new Map<number, FileFate>()
      const names = new Map<string, Set<string>>()
      let full = false
      const order = conv.atts.map((a, i) => ({ a, i })).sort((x, y) => y.a.at.getTime() - x.a.at.getTime())
      for (const { a, i } of order) {
        if (full) {
          fate.set(i, 'left')
          continue
        }
        const obj = await getObject(a.key).catch((err) => (console.warn('[export] file not read', a.key, String(err).slice(0, 160)), undefined))
        const got = obj && (await opened(a, obj))
        if (!got) {
          fate.set(i, 'gone')
          continue
        }
        // A file named only once it is read takes that name, made safe and unique in its folder.
        if (got.name) {
          const dir = a.path.slice(0, a.path.lastIndexOf('/'))
          const taken = names.get(dir) ?? new Set<string>()
          names.set(dir, taken)
          a.path = `${dir}/${entryName(shortIds(got.name, a.key), taken)}`
        }
        if (!(await zip.add(a.path, got.data, { store: true, keep, at: a.at }))) {
          full = true
          fate.set(i, 'left')
          continue
        }
        fate.set(i, 'in')
        files.push(a.path)
        if (a.transcript) {
          const tp = a.path.replace(/\.[^./]+$/, '') + '.transcript.txt'
          if (await zip.add(tp, a.transcript + '\n', { keep, at: a.at })) files.push(tp)
        }
        await beat()
      }
      await put('conversation.md', fill(history, conv.atts, (i) => fate.get(i) ?? 'left'))
      const left = [...fate.values()].filter((f) => f === 'left').length
      const gone = [...fate.values()].filter((f) => f === 'gone').length
      await zip.add('README.md', readmeMd({ now, c, files, left, gone }), { must: true, at: now })
      built = await zip.close()
      const key = exportKey(userId, exportId)
      // The person may have deleted their account (or the export) while it was built: the erase has cleared their
      // exports folder by then, so an upload now would leave the whole zip there with nothing pointing at it.
      await stillWanted(userId, exportId)
      await putStream(key, Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>, built.size, 'application/zip')
      // And if it went in the moment after that check, the file just uploaded is removed again.
      const ready = await markReady(userId, exportId, key, built.size, new Date()).catch(async (err) => {
        await deleteObject(key).catch((e) => console.error('[export] could not remove an export nobody wants', String(e).slice(0, 160)))
        throw err
      })
      exportsBuilt.inc({ result: 'ready' })
      changed.exports(userId)
      return { key, size: built.size, files: ['README.md', ...files], left, gone, first: ready.first }
    } catch (err) {
      await zip.abandon()
      throw err
    }
  } catch (err) {
    exportsBuilt.inc({ result: 'failed' })
    // An export that is ready stays ready: a rebuild that fails leaves the file that was there.
    await q(`UPDATE exports SET status = 'failed', error = $3 WHERE id = $1 AND user_id = $2 AND status <> 'ready'`, [exportId, userId, String((err as Error)?.stack ?? err).slice(0, 1000)])
      .catch((e) => console.error('[export] could not mark failed', e))
    changed.exports(userId)
    throw err
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** Throws unless the person's account and this export are both still there, just before the zip is uploaded. */
async function stillWanted(userId: string, exportId: string): Promise<void> {
  const [r] = await q<{ status: string }>(`SELECT u.status FROM exports e JOIN users u ON u.id = e.user_id WHERE e.id = $1 AND e.user_id = $2`, [exportId, userId])
  if (!r) throw new Error('the export was removed while it was built')
  if (r.status === 'deleted') throw new Error('the account is gone')
}

/**
 * A file's contents as the person can open them, and its own name when the path did not have one: a file sent
 * between two Impulses is opened from its seal (it holds its name), a file saved from mail carries its name beside
 * it. A seal that does not open is a file no longer kept, never a failed export.
 */
async function opened(a: Att, obj: { data: Uint8Array; meta: Record<string, string> }): Promise<{ data: Uint8Array; name?: string } | undefined> {
  if (a.sealed) {
    try {
      const f = await unseal<{ data: string; name?: string }>(obj.data, a.sealed)
      return { data: new Uint8Array(Buffer.from(f.data, 'base64')), name: f.name || 'file' }
    } catch (err) {
      console.warn('[export] a shared file did not open', String(err).slice(0, 160))
      return undefined
    }
  }
  return { data: obj.data, ...(a.named ? { name: obj.meta.name || a.path.split('/').at(-1)! } : {}) }
}

/**
 * Marks the export ready, with its file, size and expiry together. Says whether it was ready before (a rebuild):
 * the row is locked while it is read, so two builds finishing at once agree on which was first.
 */
async function markReady(userId: string, exportId: string, key: string, size: number, at: Date): Promise<{ first: boolean }> {
  const [r] = await q<{ was: Date | null }>(
    `UPDATE exports e SET status = 'ready', r2_key = $3, size = $4, ready_at = $5, expires_at = $6, error = NULL
     FROM (SELECT id, ready_at FROM exports WHERE id = $1 AND user_id = $2 AND EXISTS (SELECT 1 FROM users WHERE id = $2 AND status <> 'deleted') FOR UPDATE) old
     WHERE e.id = old.id RETURNING old.ready_at AS was`,
    [exportId, userId, key, size, at, new Date(at.getTime() + EXPORT_TTL_MS)],
  )
  if (!r) throw new Error('the export was removed while it was built')
  return { first: !r.was }
}

// Bringing an Instinct export in (run.ts): the upload, its two jobs, and a sweep of any upload left unread.
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { RAW_BODY, json, route } from '../server.ts'
import { AuthError } from '../web/auth.ts'
import { open } from '../web/chat.ts'
import { onJob, onTick } from '../worker.ts'
import { queueOrRun } from '../runnow.ts'
import { allow, ceilings, takeSlot, windows } from '../safety/limits.ts'
import { deleteObject, listObjects, putStream } from '../storage/r2.ts'
import { IMPORTS_FOLDER } from '../storage/keys.ts'
import { BadZip, kindOfZip } from './instinct.ts'
import { INSTINCT_DISTILLED, INSTINCT_IMPORT, importKey, instinctDistilled, instinctImport, storageReader } from './run.ts'

onJob(INSTINCT_IMPORT, (job) => instinctImport(job))
onJob(INSTINCT_DISTILLED, (job) => instinctDistilled(job))

/** Said when the file is not an Instinct export, Impulse's own included. */
export const NOT_INSTINCT = "That file isn't an Instinct export. In Instinct, download your data, then choose the zip file it gives you."

/**
 * An Instinct export, its bytes as the body (the server reads no body for this route). Its size is said up front
 * and held to, it goes straight to storage, and it is checked to be an Instinct export by reading only its
 * directory and README before anything is queued; a file that is not one is deleted and refused.
 */
RAW_BODY.add('/api/me/import/instinct')
route('POST', '/api/me/import/instinct', async (req, res, ctx) => {
  const u = open(ctx)
  const size = Number(req.headers['content-length'])
  if (!Number.isInteger(size) || size < 0) throw new AuthError('Bad request.', 411)
  if (size === 0) throw new AuthError('That file is empty.')
  if (size > ceilings.importMb() * 1024 * 1024) throw new AuthError(`That file is larger than ${ceilings.importMb()} MB.`, 413)
  if (!(await allow(`import:${u.id}`, ceilings.importsPerPersonPerDay(), windows.DAY))) throw new AuthError('That is enough files for today. Try again tomorrow.', 429)
  const done = takeSlot(`import:${u.id}`, 1)
  if (!done) throw new AuthError('One file is already on its way. Let it finish first.', 429)
  try {
    const key = importKey(u.id, randomUUID())
    await putStream(key, Readable.toWeb(req) as ReadableStream<Uint8Array>, size, 'application/zip').catch((e) => {
      console.warn('[import]', String(e).slice(0, 160))
      throw new AuthError('That file did not arrive whole. Try sending it again.', 400)
    })
    let kind: string
    try {
      kind = await kindOfZip(size, storageReader(key))
    } catch (err) {
      if (!(err instanceof BadZip)) {
        await deleteObject(key).catch(() => {})
        throw err
      }
      kind = 'other'
    }
    if (kind !== 'instinct') {
      await deleteObject(key).catch((err) => console.warn('[import] refused file not deleted', String(err).slice(0, 160)))
      throw new AuthError(NOT_INSTINCT)
    }
    await queueOrRun(INSTINCT_IMPORT, u.id, { key }, { id: `${INSTINCT_IMPORT}:${key}` })
    json(res, 200, { ok: true })
  } finally {
    done()
  }
})

/**
 * Uploads are deleted as soon as they are read. One left behind (its job given up on) is deleted after a day, so a
 * file holding everything another assistant kept never stays.
 */
export const IMPORT_KEEP_MS = 86400_000
export async function sweepImports(now = new Date()) {
  for (const o of await listObjects(`${IMPORTS_FOLDER}/`)) {
    if (now.getTime() - o.at.getTime() > IMPORT_KEEP_MS) await deleteObject(o.key)
  }
}
onTick('imports', 60 * 60_000, () => sweepImports())

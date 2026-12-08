// An Instinct export sent in a chat (WhatsApp, iMessage, Telegram, SMS or the app), as well as from Settings (owner,
// 2026-12-08). Once a message's files are kept (gateway/inbound.ts keepAttachments), each zip in the person's own
// folder is checked from its directory and README alone, by byte range, and only a real Instinct export starts the
// import (run.ts). Anything else, Impulse's own export included, is an ordinary file. The file stays where it is, as
// the person's own attachment in their chat: only an upload from Settings, which is nowhere else, is deleted once read.
import { queueOrRun } from '../runnow.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { headObject } from '../storage/r2.ts'
import type { User } from '../db/repo.ts'
import type { Attachment } from '../gateway/types.ts'
import { BadZip, INSTINCT_IMPORT, kindOfZip } from './instinct.ts'
import { storageReader } from './run.ts'

const isZip = (a: Attachment) => /^application\/(x-)?zip(-compressed)?$/i.test(a.mime) || /\.zip$/i.test(a.name ?? '') || /\.zip$/i.test(a.url)

/**
 * The message's files, each Instinct export marked and its import started, once per file. Never fails the message: a
 * zip that cannot be read is simply a file. Within the same three a day per person as an upload from Settings.
 */
export async function instinctsIn(user: User, files: Attachment[]): Promise<Attachment[]> {
  const out: Attachment[] = []
  for (const a of files) {
    const key = a.url.startsWith(`r2:inbound/${user.id}/`) ? a.url.slice(3) : undefined
    if (!key || !isZip(a)) {
      out.push(a)
      continue
    }
    try {
      const head = await headObject(key)
      const instinct = !!head && (await kindOfZip(head.size, storageReader(key))) === 'instinct'
      const id = `${INSTINCT_IMPORT}:${key}`
      if (instinct && (await allow(`import:${user.id}`, ceilings.importsPerPersonPerDay(), windows.DAY))) {
        await queueOrRun(INSTINCT_IMPORT, user.id, { key }, { id })
        out.push({ ...a, instinct: true })
        continue
      }
    } catch (err) {
      if (!(err instanceof BadZip)) console.warn('[import] zip in chat not checked:', String(err).slice(0, 160))
    }
    out.push(a)
  }
  return out
}

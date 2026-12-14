// Bringing an Instinct export in, as two jobs. The first reads the uploaded zip (instinct.ts) and asks the model,
// through the batch, to write Impulse's own notes from it; the zip is deleted as soon as that is asked. The second
// stores the notes when the answer comes and tells the person, once.
//
// Every note brought over:
// - carries the source "instinct", so "Delete imported data" removes them all, and the export says where it came from;
// - is "inferred" or "unconfirmed", never "said": Instinct's file does not say which things the person said
//   themselves, and Impulse states only what it knows as fact;
// - passes the same check as anything noticed in an account (sensitive.ts): no number that identifies or pays, and
//   no health detail, since nothing here shows the person told it.
// Reminders still set in Instinct are offered in the message, never set: the person says which they want.

import { decideLater } from '../agent/claude.ts'
import { appLink, sendToUser } from '../agent/outbox.ts'
import { config } from '../config.ts'
import { q } from '../db/pool.ts'
import { events, memory, users, type Job } from '../db/repo.ts'
import { forgottenSince } from '../memory/forgotten.ts'
import { markProfileDue } from '../memory/profile.ts'
import { sensitive } from '../memory/sensitive.ts'
import { deleteObject, headObject, openObject } from '../storage/r2.ts'
import { IMPORTS_FOLDER } from '../storage/keys.ts'
import { BadZip, COULD_NOT_READ, distilInput, doneText as sharedDone, grants, IMPORTED_KINDS, INSTINCT_DISTILLED, INSTINCT_IMPORT, INSTINCT_RULE, INSTINCT_SCHEMA, INSTINCT_SOURCE, MAX_IMPORTED, readInstinct, STOPPED, type InstinctExport, type Reminder } from './instinct.ts'

export { INSTINCT_DISTILLED, INSTINCT_IMPORT, IMPORTED_KINDS, MAX_IMPORTED, STOPPED, distilInput }
export const DISTIL_RULE = INSTINCT_RULE
import type { ReadAt } from './zip.ts'

/** Recorded once per uploaded file when the person has been told, so the message is never sent twice. */
export const INSTINCT_IMPORTED = 'instinct_imported'
/** Where an upload waits until it is read: the person's own folder, removed with their account. */
export const importKey = (userId: string, id: string) => `${IMPORTS_FOLDER}/${userId}/${id}.zip`

/** The kinds a note brought over may have: what learning from chat writes (learn.ts), and nothing that grants. */
/** Reads a stored file by byte range, as the zip reader asks. */
export const storageReader = (key: string): ReadAt => async (start, end) => {
  const r = await openObject(key, { range: `bytes=${start}-${end - 1}` })
  if (r.status !== 206 && r.status !== 200) throw new BadZip(`storage answered ${r.status}`)
  const b = new Uint8Array(await r.arrayBuffer())
  // A store that ignores the range sends the whole file: the part asked for is cut from it.
  return r.status === 200 ? b.subarray(start, end) : b
}

/** Whether `key` is one of this person's uploads: a payload's key is never trusted to be theirs. */
/**
 * Whether `key` is one of this person's files to import: an upload from Settings, or a zip they sent in a chat
 * (import/chat.ts). A payload's key is never trusted to be theirs.
 */
const theirs = (userId: string, key: unknown): key is string =>
  typeof key === 'string' && ((/^imports\/[^/]+\/[0-9a-f-]{36}\.zip$/.test(key) && key.startsWith(`imports/${userId}/`)) || (/^inbound\/[^/]+\/[0-9a-f-]{36}\.[a-z0-9]{1,5}$/.test(key) && key.startsWith(`inbound/${userId}/`)))
/** A file sent in a chat is the person's own attachment there: it is read, never deleted. */
const dropUpload = (key: string) => (key.startsWith('imports/') ? deleteObject(key) : Promise.resolve())

/** Said when the notes came back after the person deleted their imported data or forgot something. */


/** Reads the upload and asks for the notes. The file is deleted as soon as the asking is stored. */
export async function instinctImport(job: Job, send = sendToUser, read = storageReader) {
  const p = job.payload as { key?: unknown }
  if (!job.userId || !theirs(job.userId, p.key)) return
  const key = p.key
  const user = await users.byId(job.userId)
  if (!user || user.status === 'deleted') return void (await dropUpload(key))
  const head = await headObject(key)
  // Gone already: a run of this job before this one asked, and deleted it.
  if (!head) return
  let x: InstinctExport | string
  try {
    x = await readInstinct(head.size, read(key))
  } catch (err) {
    if (!(err instanceof BadZip)) throw err
    x = 'other'
  }
  if (typeof x === 'string') {
    await dropUpload(key)
    await send(user, { kind: 'text', text: COULD_NOT_READ }, { origin: 'task' })
    return
  }
  await decideLater({
    userId: user.id,
    purpose: 'instinct_import',
    model: config.models.main,
    system: INSTINCT_RULE,
    input: distilInput(x) || '(Instinct kept nothing about them.)',
    schema: INSTINCT_SCHEMA,
    then: INSTINCT_DISTILLED,
    payload: { key, asked: Date.now(), reminders: x.reminders, google: x.google },
  })
  await dropUpload(key)
}

/** The words of the message that says it is done (shared/instinct.ts), with where to connect Google. */
export const doneText = (o: { notes: number; reminders: Reminder[]; google: boolean }) => sharedDone(o, appLink('/connections'))

/** Stores the notes that came back and tells the person, once per uploaded file. */
export async function instinctDistilled(job: Job, send = sendToUser) {
  const p = job.payload as { key?: unknown; asked?: number; reminders?: Reminder[]; google?: boolean; result?: { notes?: unknown } }
  if (!job.userId || !theirs(job.userId, p.key)) return
  const user = await users.byId(job.userId)
  if (!user || user.status === 'deleted') return
  // Told once per uploaded file: recorded before sending, so a run after a crash between the two never sends it
  // again. Served by events_user_id_kind_created_at.
  const [told] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM events WHERE user_id = $1 AND kind = $2 AND payload->>'key' = $3`, [user.id, INSTINCT_IMPORTED, p.key])
  // Asked before they deleted their imported data or forgot a note: storing it now would bring that back. The upload
  // is gone already, so they are told to send it again if they still want it.
  if (p.asked !== undefined && (await forgottenSince(user.id, p.asked))) {
    if (told!.n) return
    await events.note(user.id, INSTINCT_IMPORTED, { key: p.key, notes: 0, dropped: true })
    await send(user, { kind: 'text', text: STOPPED }, { origin: 'task' })
    return
  }
  const notes = Array.isArray(p.result?.notes) ? (p.result.notes as Array<Record<string, unknown>>).slice(0, MAX_IMPORTED) : []
  let added = 0
  for (const n of notes) {
    const kind = String(n.kind ?? '')
    const text = String(n.text ?? '').trim().slice(0, 300)
    let subject = String(n.subject ?? '').trim().slice(0, 80)
    if (!(IMPORTED_KINDS as readonly string[]).includes(kind) || !text || sensitive(`${subject} ${text}`) || grants(`${subject} ${text}`)) continue
    // "home" is read as where they live (memory.home), so only a fact may have it as its subject.
    if (kind !== 'fact' && /^home$/i.test(subject)) subject = ''
    const basis = n.basis === 'unconfirmed' ? 'unconfirmed' : 'inferred'
    if ((await memory.keep(user.id, kind, text, subject || undefined, basis, INSTINCT_SOURCE)).added) added++
  }
  if (added) await markProfileDue(user.id)
  if (told!.n) return
  await events.note(user.id, INSTINCT_IMPORTED, { key: p.key, notes: added })
  const [google] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM connectors WHERE user_id = $1 AND provider = 'google'`, [user.id])
  const reminders = (Array.isArray(p.reminders) ? p.reminders : []).filter((r) => r && typeof r.when === 'string' && typeof r.text === 'string')
  await send(user, { kind: 'text', text: doneText({ notes: added, reminders, google: !!p.google && !google!.n }) }, { origin: 'task' })
}

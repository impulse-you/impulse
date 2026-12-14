// Bringing an Instinct export over on the phone. Sending its zip in the chat starts a task: the reader and its rules are
// the server's own (shared/instinct.ts), and the export is read from the copy kept with the message, a little at a
// time, never whole. The phone's model holds far less than the server's, so what Instinct knew is written into notes
// one part at a time under the same rule, merged up to the same 150, and the task keeps its place between parts, so
// a stopped app carries on where it was. Every note carries the source "instinct", so "Delete imported data" removes
// them, and deleting while it reads stops it with nothing more kept.
import { Inflate as Inflater } from 'fflate'
import { File } from 'expo-file-system'
import {
  BadZip, COULD_NOT_READ, distilInput, doneText, grants, IMPORTED_KINDS, INSTINCT_RULE, INSTINCT_SCHEMA, INSTINCT_SOURCE, kindOfZip, MAX_IMPORTED,
  readInstinct, STOPPED, type InstinctExport, type Reminder,
} from '@shared/instinct'
import type { Inflate, ReadAt } from '@shared/zip'
import { FORGOT_IMPORTED, messages, notes, settings, tasks } from './db/repo'
import { roomFor } from './engine/budget'
import { beforeRouting } from './engine/turn'
import { askJson } from './model/ask'
import { theModel } from './model'
import { ModelError, type LocalModel } from './model/types'
import { addWorker, startTask } from './work/runner'
import { hasGmail } from './connect/google'

const CONNECT_HERE = 'You can connect it in Settings, under Connected accounts.'
/**
 * Notes asked for from one part: a part is a slice of the export, so fewer than the whole file's 150. Each note is up
 * to 240 characters with its subject and the JSON around it, at most about 120 tokens, so the answer holds them all.
 */
export const PER_PART = 15
export const ANSWER_TOKENS = PER_PART * 120 + 100

/**
 * fflate's inflater, stopped as soon as its output passes the cap: the deflate data is fed a little at a time, so a
 * zip bomb is refused after a few megabytes of output, never after inflating all of it.
 */
export const phoneInflate: Inflate = (data, maxBytes) => {
  const parts: Uint8Array[] = []
  let total = 0
  const inf = new Inflater((chunk) => {
    total += chunk.length
    if (total > maxBytes) throw new BadZip('entry too big')
    parts.push(chunk)
  })
  const STEP = 4096
  if (!data.length) inf.push(data, true)
  for (let i = 0; i < data.length; i += STEP) inf.push(data.subarray(i, i + STEP), i + STEP >= data.length)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** Reads a file on the phone by byte range, as the zip reader asks. */
export function fileReader(uri: string): { size: number; readAt: ReadAt; close(): void } {
  const file = new File(uri)
  const handle = file.open()
  return {
    size: file.size,
    readAt: async (start, end) => {
      handle.offset = start
      return handle.readBytes(end - start)
    },
    close: () => handle.close(),
  }
}

/**
 * How much room text takes. The window is counted at three characters a token, which holds for English; a letter
 * outside ASCII (another script, an accent) takes nearer a token of its own, so it is counted three times.
 */
export const weightOf = (text: string) => text.length + 2 * (text.match(/[^\x00-\x7f]/g)?.length ?? 0)

/** The longest start of `text` that weighs at most `room`. */
function startOf(text: string, room: number): string {
  if (weightOf(text) <= room) return text
  let lo = 0
  let hi = Math.min(text.length, room)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (weightOf(text.slice(0, mid)) <= room) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, Math.max(lo, 1))
}

/** The export's text cut into parts the model can read with its rule and an answer, at paragraph ends. */
export function partsOf(x: InstinctExport, room: number): string[] {
  const out: string[] = []
  let cur = ''
  for (const para of distilInput(x).split(/\n{2,}/)) {
    for (let p = para; p; ) {
      const take = startOf(p, room)
      p = p.slice(take.length)
      if (cur && weightOf(cur) + weightOf(take) + 2 > room) {
        out.push(cur)
        cur = ''
      }
      cur = cur ? `${cur}\n\n${take}` : take
    }
  }
  if (cur.trim()) out.push(cur)
  return out
}

/** Keeps one part's notes, with the server's checks. Answers how many were new. */
async function keepAll(found: Array<Record<string, unknown>>, room: number): Promise<number> {
  const known = new Set((await notes.all()).map((n) => n.id))
  let added = 0
  for (const n of found) {
    const kind = String(n.kind ?? '')
    const text = String(n.text ?? '').trim().slice(0, 300)
    let subject = String(n.subject ?? '').trim().slice(0, 80)
    if (!(IMPORTED_KINDS as readonly string[]).includes(kind) || !text || grants(`${subject} ${text}`)) continue
    // "home" is read as where they live, so only a fact may have it as its subject.
    if (kind !== 'fact' && /^home$/i.test(subject)) subject = ''
    if (added >= room) break
    const kept = await notes.keep({ kind, text, subject: subject || null, basis: n.basis === 'unconfirmed' ? 'unconfirmed' : 'inferred', source: INSTINCT_SOURCE })
    if ('id' in kept && !known.has(kept.id)) {
      known.add(kept.id)
      added++
    }
  }
  return added
}

interface State { uri: string; started: string; part?: number; added?: number; reminders?: Reminder[]; google?: boolean }

/** The task: reads the export, then writes notes from it part by part, keeping its place after each. */
export async function importWorker(model: LocalModel, t: { id: string; state: Record<string, unknown> | null }, signal: AbortSignal) {
  const s = t.state as State | null
  if (!s?.uri) return { result: COULD_NOT_READ, failed: true }
  let x: InstinctExport | 'impulse' | 'other'
  const file = (() => {
    try {
      return fileReader(s.uri)
    } catch {
      return undefined
    }
  })()
  if (!file) return { result: COULD_NOT_READ, failed: true }
  try {
    x = await readInstinct(file.size, file.readAt, phoneInflate)
  } catch (err) {
    if (!(err instanceof BadZip)) throw err
    x = 'other'
  } finally {
    file.close()
  }
  if (typeof x === 'string') return { result: COULD_NOT_READ, failed: true }
  const system = `${INSTINCT_RULE}\n\nThis is one part of what Instinct kept. Return at most ${PER_PART} notes from it.`
  const room = roomFor(model.window, ANSWER_TOKENS) - system.length - 200
  const parts = partsOf(x, room)
  const schema = { ...INSTINCT_SCHEMA, properties: { notes: { ...INSTINCT_SCHEMA.properties.notes, maxItems: PER_PART } } }
  let added = s.added ?? 0
  for (let i = s.part ?? 0; i < parts.length && added < MAX_IMPORTED; i++) {
    // Paused by the phone: the place is saved, and the runner takes the task up again.
    if (signal.aborted) throw new ModelError('stopped', 'Paused.')
    const forgot = await settings.get(FORGOT_IMPORTED)
    if (forgot && forgot > s.started) return { result: STOPPED }
    await tasks.step(t.id, `Reading part ${i + 1} of ${parts.length}`, false)
    let found: Array<Record<string, unknown>> = []
    try {
      found = (await askJson<{ notes: Array<Record<string, unknown>> }>(model, { system, prompt: parts[i]!, schema, maxTokens: ANSWER_TOKENS, temperature: 0.2, lane: 'work' })).notes ?? []
    } catch (e) {
      // One part the model could not answer, or that did not fit after all, is passed over: the rest still count.
      if (!(e instanceof ModelError) || (e.kind !== 'confused' && e.kind !== 'too_long')) throw e
    }
    // Deleted while the model read this part: nothing from it is kept.
    const forgotNow = await settings.get(FORGOT_IMPORTED)
    if (forgotNow && forgotNow > s.started) return { result: STOPPED }
    added += await keepAll(found, MAX_IMPORTED - added)
    await tasks.set(t.id, { state: { ...s, part: i + 1, added } })
    await tasks.step(t.id, `Read part ${i + 1} of ${parts.length}`)
  }
  const google = x.google && !(await hasGmail().catch(() => false))
  return { result: doneText({ notes: added, reminders: x.reminders, google }, CONNECT_HERE) }
}

addWorker('import', async (t, signal) => {
  const model = await theModel()
  if (!model) return { waiting: 'The model is not ready yet.' }
  return importWorker(model, t, signal)
})

/** A zip sent in the chat that is an Instinct export starts the import, and is answered with its task card. */
beforeRouting(async (_text, messageId) => {
  const m = await messages.row(messageId)
  const zip = m?.files.find((f) => /\.zip$/i.test(f.name ?? '') || /zip/.test(f.mime ?? ''))
  if (!zip) return undefined
  let kind: 'instinct' | 'impulse' | 'other' = 'other'
  try {
    const file = fileReader(zip.url)
    try {
      kind = await kindOfZip(file.size, file.readAt, phoneInflate)
    } finally {
      file.close()
    }
  } catch {
    return undefined
  }
  if (kind !== 'instinct') return undefined
  const id = await startTask({ title: 'Bring over your Instinct data', goal: 'Bring over what Instinct knew about me', kind: 'import', messageId, state: { uri: zip.url, started: new Date().toISOString() } })
  return [{ text: "That's your Instinct export. I'll read it in the background and tell you here what I brought over.", card: { kind: 'task', task: id } }]
})

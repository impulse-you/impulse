// Reading an Instinct data export (the zip Instinct's "Download my data" gives), so someone moving to Impulse brings
// what Instinct knew about them. Only an allow-list of its files is read, and only as evidence for one model call
// that writes Impulse's own notes (run.ts):
//
// - what-instinct-knows/about-you.md, memory.md and timeline/*.md: what it knew, and their days with it;
// - conversation-history.md: the latest part only, for what they said that the notes missed;
// - tasks.md: only its reminders, so the ones still set can be offered again (never its to-dos, which are
//   Instinct's own logs of work and would be acted on if made into tasks here);
// - connections/accounts.md: only whether Google was connected, to offer connecting it here.
//
// Everything else is left in the file: the mail and calendar indexes (a copy of Google's past, which Impulse never
// takes), the pages Instinct made (another site's HTML), attachments and browsing activity. Sections where Instinct
// kept what it may do without asking, what trusted people may get and how it may pay are dropped before the model
// sees anything: they would read as instructions, and Impulse's own permissions are the person's to give here.

import { BadZip, listZip, readEntry, type ReadAt, type ZipEntry } from './zip.ts'

/** The source every note brought over from Instinct carries, so "Delete imported data" removes them all. */
export const INSTINCT_SOURCE = 'instinct'
/** The job that reads an upload, and the one that stores the notes when the batch answers (run.ts). */
export const INSTINCT_IMPORT = 'instinct_import'
export const INSTINCT_DISTILLED = 'instinct_distilled'

/**
 * Words that grant leave to act: "may pay up to 500 without asking", "no need to confirm". The model is told to
 * leave such things out, and a note that still says one is dropped, since a note read back in every turn would act
 * as permission the person never gave Impulse.
 */
export function grants(text: string): boolean {
  return /\bwithout (asking|confirm|confirmation|checking|approval|permission)\b|\bno need to (ask|confirm|check)\b|\b(may|can|is allowed to|allowed to|permitted to|authori[sz]ed to)\s+(pay|spend|book|buy|order|charge|purchase|transfer|share|sign)\b|\bauto-?(pay|approve)/i.test(text)
}

export const INSTINCT_CAPS = {
  /** The largest file read from the zip. Instinct's notes are a few kilobytes; a conversation can be megabytes. */
  fileBytes: 8 * 1024 * 1024,
  /** Timeline files read, newest first: four years of months. */
  months: 48,
  /** The characters given to the model, in all, and from each part. */
  input: 120_000,
  about: 12_000,
  memory: 50_000,
  timeline: 25_000,
  conversation: 30_000,
}

export interface Reminder {
  /** When it was set to go off, as Instinct wrote it ("Once on Dec 12, 2026 at 7 PM"). */
  when: string
  text: string
}

export interface InstinctExport {
  about: string
  memory: string
  timeline: string
  conversation: string
  reminders: Reminder[]
  google: boolean
}

/** What a README says at its top: an Instinct export, Impulse's own, or something else. */
export function exportKind(readme: string): 'instinct' | 'impulse' | 'other' {
  const first = readme.split('\n').find((l) => l.trim())?.trim() ?? ''
  if (/^#\s+Your Instinct data\b/i.test(first)) return 'instinct'
  if (/^#\s+Your Impulse data\b/i.test(first)) return 'impulse'
  return 'other'
}

/** Headings of sections that are about what Instinct may do, never about the person: dropped whole. */
const NOT_ABOUT_THEM = /permission|trust|can ask for|without asking|unprompted|reaches (him|her|them)|accounts? .*can use|payments?|purchases? through|shared baseline|recipients|current scope|unresolved|^connection$/i

/**
 * A Markdown file without the sections that are about what Instinct may do. A section runs from its heading to the
 * next heading of the same or a higher level, and a note in memory.md runs to its "---".
 */
export function withoutPermissions(md: string): string {
  const out: string[] = []
  let dropping = 0
  // A note whose first heading is about permissions is dropped to its "---", whatever headings it has inside.
  let note: 'start' | 'kept' | 'dropped' = 'start'
  for (const line of md.split('\n')) {
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (/^---\s*$/.test(line)) {
      dropping = 0
      note = 'start'
    } else if (h) {
      const level = h[1]!.length
      const off = NOT_ABOUT_THEM.test(h[2]!.replace(/\[\[|\]\]/g, '').trim())
      if (note === 'start' && level > 1) note = off ? 'dropped' : 'kept'
      if (dropping && level > dropping) continue
      dropping = off ? level : 0
    }
    if (!dropping && note !== 'dropped') out.push(line)
  }
  // Instinct links people as [[name]]: plain words read better and carry nothing more.
  return out.join('\n').replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * The reminders still set in Instinct: those its file marks neither deleted nor finished, and, for one set once,
 * not already past. `now` with a day of slack, since Instinct writes the time in the person's own zone.
 */
export function openReminders(tasks: string, now = new Date()): Reminder[] {
  const start = tasks.search(/^#\s+Reminders/m)
  if (start < 0) return []
  const blocks = tasks.slice(start).split(/^##\s+/m).slice(1)
  const out: Reminder[] = []
  for (const b of blocks) {
    const lines = b.split('\n')
    const when = lines[0]!.trim()
    const rest = lines.slice(1).map((l) => l.trim()).filter((l) => l && l !== '---' && !/^#/.test(l))
    const status = rest[0]?.match(/^\*(.+)\*$/)?.[1] ?? ''
    if (/^(deleted|finished|cancel|done|expired|completed)/i.test(status)) continue
    // Its date alone, since "3 PM" without minutes does not parse: the day of slack covers the time.
    const once = when.match(/^Once on (.+?)(?: at .+)?$/i)
    if (once) {
      const at = Date.parse(once[1]!)
      if (Number.isFinite(at) && at < now.getTime() - 86400_000) continue
    }
    const text = rest.filter((l) => l !== `*${status}*`).join(' ').slice(0, 300)
    if (when && text) out.push({ when: when.slice(0, 80), text })
  }
  return out.slice(0, 20)
}

/**
 * The files of the export, found whether they sit at the top of the zip or in one folder (someone who unzipped it
 * and zipped it again), and never in a Mac's __MACOSX copy.
 */
function finder(entries: ZipEntry[]) {
  const files = entries.filter((e) => !e.name.startsWith('__MACOSX/') && !e.name.endsWith('/'))
  const readme = files.find((e) => /^(?:[^/]+\/)?README\.md$/.test(e.name))
  const root = readme ? readme.name.slice(0, -'README.md'.length) : ''
  const byName = new Map(files.filter((e) => e.name.startsWith(root)).map((e) => [e.name.slice(root.length), e]))
  return { readme, byName }
}

/** What kind of export a zip is, from its directory and README alone: the check made as it is uploaded. */
export async function kindOfZip(size: number, readAt: ReadAt): Promise<'instinct' | 'impulse' | 'other'> {
  const { readme } = finder(await listZip(size, readAt))
  return readme ? exportKind((await readEntry(readme, size, readAt, 64 * 1024)).toString('utf8')) : 'other'
}

/**
 * Reads an Instinct export from a zip of `size` bytes. 'impulse' or 'other' when it is not one: Impulse's own
 * export, or any other file. Throws BadZip when the zip itself cannot be read.
 */
export async function readInstinct(size: number, readAt: ReadAt, now = new Date()): Promise<InstinctExport | 'impulse' | 'other'> {
  const { readme, byName } = finder(await listZip(size, readAt))
  if (!readme) return 'other'
  const text = async (e: ZipEntry | undefined) => (e ? (await readEntry(e, size, readAt, INSTINCT_CAPS.fileBytes)).toString('utf8') : '')
  const kind = exportKind(await text(readme))
  if (kind !== 'instinct') return kind
  const months = [...byName.keys()].filter((n) => /^what-instinct-knows\/timeline\/\d{4}-\d{2}\.md$/.test(n)).sort().reverse().slice(0, INSTINCT_CAPS.months)
  const timeline: string[] = []
  for (const m of months) timeline.push(await text(byName.get(m)))
  const conversation = await text(byName.get('conversation-history.md'))
  const accounts = await text(byName.get('connections/accounts.md'))
  return {
    about: withoutPermissions(await text(byName.get('what-instinct-knows/about-you.md'))).slice(0, INSTINCT_CAPS.about),
    memory: withoutPermissions(await text(byName.get('what-instinct-knows/memory.md'))).slice(0, INSTINCT_CAPS.memory),
    timeline: timeline.join('\n\n').slice(0, INSTINCT_CAPS.timeline),
    // The latest part: the start of a long history is the least likely to still hold.
    conversation: conversation.slice(-INSTINCT_CAPS.conversation),
    reminders: openReminders(await text(byName.get('tasks.md')), now),
    google: /^- \*\*(Gmail|Google [^*]+)\*\*.*\bconnected\b/im.test(accounts),
  }
}

export { BadZip }

// A doc Impulse writes (a prep doc before a meeting, questions to bring, what is known about something): lines in
// sections, each line saying how it is known. The server draws it (src/pages/doc.ts), never the model's own HTML,
// so a source is never dropped and an inference never reads as a fact. One shape for the server, the web client and
// the app.

/** Where a line came from. "inferred" is Impulse's own suggestion or reading, drawn as such, never as a fact. */
export const SOURCE_KINDS = ['said', 'mail', 'calendar', 'drive', 'web', 'inferred'] as const
export type SourceKind = (typeof SOURCE_KINDS)[number]

/** The kinds read from a connected account: a doc holding one is imported data. */
export const ACCOUNT_KINDS: readonly SourceKind[] = ['mail', 'calendar', 'drive']

export interface DocSource {
  /** How the person would name it: "Anushka's calendar invite", "your Drive", "Dhiraj's mail". */
  label: string
  kind: SourceKind
  /** The day it was read or sent, YYYY-MM-DD. */
  at?: string
  /** The Google event, mail or file id it came from. */
  ref?: string
}

export interface DocItem {
  text: string
  /** None means Impulse's own suggestion, drawn as one. */
  source?: DocSource
}

export interface DocSection {
  heading: string
  /** Numbered (questions to bring, steps) rather than bulleted. */
  numbered?: boolean
  items: DocItem[]
}

export interface Doc {
  /** One or two sentences on what this is and what was assumed. */
  lede: string
  sections: DocSection[]
}

export const DOC_LIMITS = { title: 90, lede: 500, sections: 12, items: 40, heading: 90, text: 700, label: 90 }

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/** A doc as the model gave it, checked and trimmed, or why it cannot be one. */
export function readDoc(raw: unknown): Doc | string {
  const d = raw as { lede?: unknown; sections?: unknown } | null
  const lede = str(d?.lede)
  if (!lede) return 'lede is missing: one or two sentences on what this is.'
  if (lede.length > DOC_LIMITS.lede) return `lede is longer than ${DOC_LIMITS.lede} characters.`
  if (!Array.isArray(d!.sections) || !d!.sections.length) return 'sections is missing: at least one, each with a heading and items.'
  if (d!.sections.length > DOC_LIMITS.sections) return `At most ${DOC_LIMITS.sections} sections.`
  const sections: DocSection[] = []
  for (const [k, s] of (d!.sections as unknown[]).entries()) {
    const x = s as { heading?: unknown; numbered?: unknown; items?: unknown } | null
    const heading = str(x?.heading)
    if (!heading || heading.length > DOC_LIMITS.heading) return `Section ${k + 1} needs a heading of at most ${DOC_LIMITS.heading} characters.`
    if (!Array.isArray(x!.items) || !x!.items.length) return `Section ${k + 1} has no items.`
    if (x!.items.length > DOC_LIMITS.items) return `Section ${k + 1} has more than ${DOC_LIMITS.items} items.`
    const items: DocItem[] = []
    for (const [n, i] of (x!.items as unknown[]).entries()) {
      const it = i as { text?: unknown; source?: unknown } | null
      const text = str(it?.text)
      if (!text || text.length > DOC_LIMITS.text) return `Item ${n + 1} of section ${k + 1} needs text of at most ${DOC_LIMITS.text} characters.`
      const source = it!.source === undefined || it!.source === null ? undefined : readSource(it!.source)
      if (typeof source === 'string') return `Item ${n + 1} of section ${k + 1}: ${source}`
      items.push({ text, ...(source ? { source } : {}) })
    }
    sections.push({ heading, ...(x!.numbered === true ? { numbered: true } : {}), items })
  }
  return { lede, sections }
}

function readSource(raw: unknown): DocSource | string {
  const s = raw as { label?: unknown; kind?: unknown; at?: unknown; ref?: unknown }
  const label = str(s?.label)
  if (!label || label.length > DOC_LIMITS.label) return `its source needs a label of at most ${DOC_LIMITS.label} characters.`
  if (!SOURCE_KINDS.includes(s.kind as SourceKind)) return `its source kind must be one of ${SOURCE_KINDS.join(', ')}.`
  const at = str(s.at)
  if (at && !/^\d{4}-\d{2}-\d{2}$/.test(at)) return 'its source date must be YYYY-MM-DD.'
  const ref = str(s.ref)
  return { label, kind: s.kind as SourceKind, ...(at ? { at } : {}), ...(ref ? { ref: ref.slice(0, 200) } : {}) }
}

/** Every line of text in a doc, its lede and headings included, for the checks on what may be kept. */
export function docTexts(d: Doc): Array<{ text: string; kind?: SourceKind }> {
  return [{ text: d.lede }, ...d.sections.flatMap((s) => [{ text: s.heading }, ...s.items.flatMap((i) => [{ text: i.text, ...(i.source ? { kind: i.source.kind } : {}) }, ...(i.source ? [{ text: i.source.label, kind: i.source.kind }] : [])])])]
}

/** Whether anything in it was read from a connected account. */
export const fromAccount = (d: Doc): boolean => d.sections.some((s) => s.items.some((i) => !!i.source && ACCOUNT_KINDS.includes(i.source.kind)))

// Reading a PDF the person sends: a task, as all work is, that reads the file in Impulse's own browser (pdf.ts) and
// answers what they asked about it, or says briefly what it is. A short document is read whole. A long one is
// answered from the parts that match a question, or, asked what it says, summarised part by part and then as a whole.
import { File } from 'expo-file-system'
import { messages, tasks } from '../db/repo'
import { cut, roomFor } from '../engine/budget'
import { beforeRouting } from '../engine/turn'
import { VOICE } from '../engine/prompts'
import { tidy } from '../engine/skills'
import { theModel } from '../model'
import { ModelError, type LocalModel } from '../model/types'
import { claim, open, release, run } from '../browser/driver'
import { answerFrom, passages } from '../browser/search'
import { addWorker, startTask, type WorkerResult } from '../work/runner'
import { CHUNK, PDF_LIMITS, PDFJS, pdfSteps, type PdfText } from './pdf'

export const PDF_WORDS = {
  locked: 'That PDF is locked with a password, so I can’t read it. If you open it and save a copy without the password, I can read that.',
  pictures: 'That PDF is made of pictures of its pages, with no text in them, so I can’t read it on this phone yet.',
  big: `That PDF is larger than I can read on this phone (${Math.round(PDF_LIMITS.bytes / 1024 / 1024)} MB at most).`,
  failed: 'I couldn’t open that PDF. It may be damaged, or not a PDF after all.',
  started: "I'll read it in the background and tell you here what I find.",
}
/** What is asked when someone sends a PDF with no words. */
export const SAY_WHAT = 'Tell me briefly what this says, and what matters in it for me.'

const isPdf = (f: { name?: string | null; mime?: string | null }) => /pdf/i.test(f.mime ?? '') || /\.pdf$/i.test(f.name ?? '')
/** A question that asks what the whole document says, rather than about one thing in it. */
export const wantsGist = (q: string) => q === SAY_WHAT || /\b(summar\w*|gist|tl;?dr|what (does|is) (this|it|the)\b|what.s (this|it) (say|about)|overview|key points)/i.test(q)

/** Reads a PDF on the phone into the text of each page. */
export async function readPdf(uri: string): Promise<PdfText> {
  const file = new File(uri)
  if (file.size > PDF_LIMITS.bytes) throw new ModelError('too_long', PDF_WORDS.big)
  const steps = pdfSteps(await file.base64())
  await open(PDFJS.home)
  for (let i = 0; i < steps.length - 1; i++) await run(steps[i]!, i === 0 ? 30_000 : 15_000)
  // Reading every page takes a while on a phone: a page a second or so for a long one.
  return run<PdfText>(steps[steps.length - 1]!, Math.max(60_000, (steps.length * CHUNK) / 100))
}

const PART_RULE = 'Say in a few short sentences what this part of a document says: the facts, dates, amounts and names that matter. Only what is in it.'

/** Answers about one document's text: whole if it fits, else by matching passages or by summarising in parts. */
export async function answerAbout(model: LocalModel, name: string, text: string, question: string, signal?: AbortSignal): Promise<string> {
  const room = roomFor(model.window, 600) - 2500
  let read = text
  if (text.length > room) {
    if (wantsGist(question)) {
      const parts: string[] = []
      const size = roomFor(model.window, 200) - PART_RULE.length - 200
      const pieces = Math.min(8, Math.ceil(text.length / size))
      const step = Math.ceil(text.length / pieces)
      for (let i = 0; i < pieces; i++) {
        if (signal?.aborted) throw new ModelError('stopped', 'Paused.')
        parts.push(tidy(await model.ask({ system: PART_RULE, prompt: cut(text.slice(i * step, (i + 1) * step), size), maxTokens: 200, temperature: 0.2, lane: 'work' })))
      }
      read = parts.map((p, i) => `Part ${i + 1} of ${pieces}: ${p}`).join('\n\n')
    } else read = passages(text, question, room)
  }
  return answerFrom(model, { question, sources: [{ title: name, url: '', text: read }] }, ANSWER_RULE, 600)
}

const ANSWER_RULE = 'Answer what they asked about the document from what it says, as Impulse, in a few short sentences or lines: the answer first, then what they would want next, such as a date to keep or an amount to pay. Say plainly if the document does not say.'

interface State { files: Array<{ uri: string; name: string }> }

export async function readWorker(model: LocalModel, t: { id: string; goal: string; state: Record<string, unknown> | null }, signal: AbortSignal): Promise<WorkerResult | { waiting: string }> {
  const files = (t.state as State | null)?.files ?? []
  if (!files.length) return { result: PDF_WORDS.failed, failed: true }
  if (!claim(t.id, 'Reading a document')) return { waiting: 'I am using the browser for another task. I will read this as soon as it is free.' }
  try {
    const out: string[] = []
    for (const f of files.slice(0, 3)) {
      if (signal.aborted) throw new ModelError('stopped', 'Paused.')
      let pdf: PdfText
      try {
        await tasks.step(t.id, `Reading ${f.name}`, false)
        pdf = await readPdf(f.uri)
      } catch (e) {
        if (e instanceof ModelError && e.kind !== 'too_long') throw e
        out.push(e instanceof ModelError ? e.message : PDF_WORDS.failed)
        continue
      }
      if (pdf.locked) {
        out.push(PDF_WORDS.locked)
        continue
      }
      const text = pdf.pages.join('\n\n').trim()
      if (text.replace(/\s/g, '').length < 20) {
        out.push(PDF_WORDS.pictures)
        continue
      }
      await tasks.step(t.id, `Read ${pdf.pages.length} pages of ${f.name}`)
      const answer = await answerAbout(model, f.name, text, t.goal, signal)
      out.push(files.length > 1 ? `${f.name}\n${answer}` : answer)
    }
    return { result: out.join('\n\n') }
  } finally {
    release(t.id)
  }
}

addWorker('read', async (t, signal) => {
  const model = await theModel()
  if (!model) throw new ModelError('unavailable', 'The model is not ready yet.')
  return readWorker(model, t, signal)
})

/** A PDF sent in the chat is read as a task, with what was asked about it, and answered with its card. */
beforeRouting(async (text, messageId) => {
  const m = await messages.row(messageId)
  const pdfs = (m?.files ?? []).filter(isPdf).map((f) => ({ uri: f.url, name: f.name ?? 'the PDF' }))
  if (!pdfs.length) return undefined
  const goal = text.trim() || SAY_WHAT
  const title = pdfs.length === 1 ? `Read ${pdfs[0]!.name}`.slice(0, 80) : `Read ${pdfs.length} documents`
  const id = await startTask({ title, goal, kind: 'read', messageId, state: { files: pdfs } })
  return [{ text: PDF_WORDS.started, card: { kind: 'task', task: id } }]
})

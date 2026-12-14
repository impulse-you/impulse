// How much of the model's window each part of a prompt may take. Counted in characters, because neither the phone's
// model nor the tests can count tokens cheaply: three characters a token is the measure (types.ts tokensOf), with
// room kept for the answer. Every prompt the engine builds goes through fit(), and the tests fail any that would not.
import { tokensOf } from '../model/types'

/** Characters a token is counted as when sizing a part. */
export const CHARS_PER_TOKEN = 3

/** The room left for the question, in characters, once the answer's tokens are kept aside. */
export const roomFor = (window: number, answerTokens: number) => (window - answerTokens - 64) * CHARS_PER_TOKEN

/** Cuts text to at most `max` characters at a word, marking the cut. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text
  const at = text.lastIndexOf(' ', max - 1)
  return `${text.slice(0, at > max * 0.6 ? at : max - 1).trimEnd()}…`
}

export interface Part {
  /** Heading the part is shown under, or none. */
  title?: string
  text: string
  /** The most characters this part may take. */
  max: number
  /** Kept whole however full the prompt is (the message itself). */
  keep?: boolean
}

/**
 * Joins the parts into one prompt within `room` characters. Each part is first cut to its own most; if they still do
 * not fit, the parts that are not kept are cut further from the last one up, so what is listed first matters most.
 */
export function fit(parts: Part[], room: number): string {
  const shown = parts.filter((p) => p.text.trim()).map((p) => ({ ...p, text: cut(p.text.trim(), p.max) }))
  const size = () => shown.reduce((n, p) => n + p.text.length + (p.title ? p.title.length + 3 : 0) + 2, 0)
  for (let i = shown.length - 1; i >= 0 && size() > room; i--) {
    const p = shown[i]!
    if (p.keep) continue
    const over = size() - room
    p.text = p.text.length - over > 80 ? cut(p.text, p.text.length - over) : ''
  }
  return shown.filter((p) => p.text).map((p) => (p.title ? `${p.title}:\n${p.text}` : p.text)).join('\n\n')
}

/** True when a prompt and its answer fit the window (for tests). */
export const fits = (system: string, prompt: string, answerTokens: number, window: number) => tokensOf(system) + tokensOf(prompt) + answerTokens <= window

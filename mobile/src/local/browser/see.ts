// What the model is shown of a page for one step: the things it can act on, as numbered lines, with those on the goal
// first, and the visible words most about the goal. A page can hold hundreds of controls and thousands of words; this
// keeps what fits the room, so a small model reads only what matters for the step.
import { queryWords } from '@shared/terms'
import type { Item, Page } from './scripts'

const words = (s: string) => new Set(queryWords(s))
const overlap = (a: Set<string>, text: string) => {
  let n = 0
  for (const w of queryWords(text)) if (a.has(w)) n++
  return n
}

/** One control as the model reads it: [12] button "Add to cart". */
export function lineOf(i: Item): string {
  const extra = [
    i.secret ? '(the person fills this in)' : '',
    i.value !== undefined && i.kind === 'field' ? `now "${i.value}"` : '',
    i.kind === 'select' && i.value ? `chosen "${i.value}"` : '',
    i.kind === 'select' && i.options?.length ? `options: ${i.options.join(' | ')}` : '',
    i.kind === 'check' ? (i.checked ? 'checked' : 'not checked') : '',
  ].filter(Boolean)
  return `[${i.id}] ${i.kind} "${i.label}"${extra.length ? ` ${extra.join(', ')}` : ''}`
}

/**
 * The page for a step, within `room` characters: its title and address, the controls (those sharing words with the
 * goal first, then in page order), and the words of the page most about the goal.
 */
export function seePage(p: Page, goal: string, room: number): string {
  const g = words(goal)
  const ranked = p.items
    .map((i, at) => ({ i, at, score: overlap(g, i.label) * 2 + (i.kind === 'field' || i.kind === 'button' ? 1 : 0) }))
    .sort((a, b) => b.score - a.score || a.at - b.at)
  const head = `Page: ${p.title}\nAddress: ${p.url.split('?')[0]}`
  const controls: string[] = []
  let used = head.length + 40
  const controlsRoom = Math.floor(room * 0.6)
  for (const { i } of ranked) {
    const l = lineOf(i)
    if (used + l.length + 1 > controlsRoom) break
    controls.push(l)
    used += l.length + 1
  }
  // Shown in page order once chosen, so the model reads the page top to bottom.
  const order = new Map(p.items.map((i, k) => [lineOf(i), k]))
  controls.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
  const texts = p.texts
    .map((t, at) => ({ t, at, score: overlap(g, t) + (at < 5 ? 1 : 0) + (/\b(total|price|error|sorry|not available|out of stock|required)\b/i.test(t) ? 2 : 0) }))
    .sort((a, b) => b.score - a.score || a.at - b.at)
  const shown: Array<{ t: string; at: number }> = []
  for (const x of texts) {
    if (used + x.t.length + 1 > room) continue
    shown.push(x)
    used += x.t.length + 1
  }
  shown.sort((a, b) => a.at - b.at)
  return `${head}\n\nWhat you can act on:\n${controls.join('\n') || '(nothing)'}\n\nWhat the page says:\n${shown.map((x) => x.t).join('\n') || '(nothing)'}`
}

// A doc's page and the checks on what one may hold (shared/doc.ts has its shape). The server draws it, so every line
// keeps its source and a line with none reads as Impulse's suggestion, never as a fact (AGENTS: a fact carries how it
// is known). Nothing that identifies or pays is ever kept in one, and nothing about health that was read from an
// account (memory/sensitive.ts).
import { ACCOUNT_KINDS, docTexts, type Doc, type DocSource, type SourceKind } from '../../shared/doc.ts'
import { healthDetail, identifying, notForLockScreen } from '../memory/sensitive.ts'

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)

/** The line a source gets after the text, as Instinct's docs show it: "(Dhiraj's mail, 9 Dec)". */
export function sourceLine(s: DocSource | undefined): string {
  if (!s || s.kind === 'inferred') return s?.label && s.kind === 'inferred' ? `Impulse's suggestion, from ${s.label}` : "Impulse's suggestion"
  const at = s.at ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${s.at}T12:00:00Z`)) : ''
  return [s.label, at].filter(Boolean).join(', ')
}

/** What a doc adds to the look of every page. */
export const DOC_CSS = `
.doc li{margin:0 0 10px}.doc .src{color:var(--faint);font-style:italic;font-size:14px}
.doc li.guess>span:first-child{color:var(--soft)}
`

/** A doc's body, drawn inside the page's shell (pages.ts adds the title, the date and the look). */
export function renderDoc(d: Doc, title: string): string {
  const list = (s: Doc['sections'][number]) => {
    const tag = s.numbered ? 'ol' : 'ul'
    const items = s.items.map((i) => `<li${!i.source || i.source.kind === 'inferred' ? ' class="guess"' : ''}><span>${esc(i.text)}</span> <span class="src">(${esc(sourceLine(i.source))})</span></li>`).join('')
    return `<h2>${esc(s.heading)}</h2><${tag}>${items}</${tag}>`
  }
  return `<div class="doc"><h1>${esc(title)}</h1><p class="lede">${esc(d.lede)}</p>${d.sections.map(list).join('')}</div>`
}

/**
 * Why this doc may not be kept, as the agent is told it, or undefined. A number that identifies or pays is never kept,
 * whoever said it. A health detail is kept only when the person said it themselves. A doc Impulse makes unasked
 * also has a title fit for a locked screen, since its link and card travel in a message it started.
 */
export function docRefused(d: Doc, title: string, o: { unasked: boolean }): string | undefined {
  if (o.unasked) {
    const found = notForLockScreen(title)
    if (found) return `Not made: you are making this unasked, so its title may show on their locked screen, and it names ${found.why}${found.word ? ` ("${found.word}")` : ''}. Give it a plain title ("Notes for Thursday's visit").`
  }
  for (const t of [{ text: title } as { text: string; kind?: SourceKind }, ...docTexts(d)]) {
    const id = identifying(t.text)
    if (id) return `Not made: it holds ${id}. Numbers like that are never kept in a doc. Leave it out (their vault keeps such things).`
    // Health is kept only from what they told Impulse: never from a line read in an account, and never in a doc made
    // unasked, which was written from what Impulse noticed.
    const noticed = (t.kind !== undefined && ACCOUNT_KINDS.includes(t.kind)) || (o.unasked && t.kind !== 'said')
    if (noticed && healthDetail(t.text)) return 'Not made: it holds a health detail that they did not tell you themselves. Leave it out.'
  }
  return undefined
}

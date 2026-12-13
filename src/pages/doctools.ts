// make_doc and edit_doc, for the main agent and for tasks: a doc of sourced lines (shared/doc.ts), drawn by the
// server. Made in a wake where Impulse speaks first (a check-in, the brief, a task it began itself), it is "made
// unasked": private, with no title in its link, and held to a title fit for a locked screen (pages/doc.ts).
import type { Tool } from '../agent/claude.ts'
import { SOURCE_KINDS } from '../../shared/doc.ts'
import { DOCS_UNASKED_A_DAY, pages } from './pages.ts'

/** How to write a doc, said once to every agent that makes one. */
export const DOC_GUIDE = `A doc is lines in sections, each line saying where it came from, drawn by Impulse in its own look. Write each line as a plain, complete sentence. Give every fact its source: label is how they would name it ("Anushka's calendar invite", "your Drive, checked 12 Dec", "Dhiraj's mail"), kind is one of ${SOURCE_KINDS.join(', ')}, at is the day (YYYY-MM-DD), ref the event, mail or file id when you have one. A line with no source, or kind inferred, is drawn as your suggestion, never as a fact: use it for what you suggest and why. numbered for questions to bring or steps. Never a number that identifies or pays (an account, a card, a code), and no health detail they did not tell you themselves. lede is one or two sentences on what it is and what you assumed. summary is one sentence for the card its link gets in chat.`

const ITEM = { type: 'object', properties: { text: { type: 'string' }, source: { type: 'object', properties: { label: { type: 'string' }, kind: { type: 'string', enum: [...SOURCE_KINDS] }, at: { type: 'string' }, ref: { type: 'string' } }, required: ['label', 'kind'], additionalProperties: false } }, required: ['text'], additionalProperties: false }
const DOC = { type: 'object', properties: { lede: { type: 'string' }, sections: { type: 'array', items: { type: 'object', properties: { heading: { type: 'string' }, numbered: { type: 'boolean' }, items: { type: 'array', items: ITEM } }, required: ['heading', 'items'], additionalProperties: false } } }, required: ['lede', 'sections'], additionalProperties: false }

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/**
 * The two tools. `unasked` says whether this wake is Impulse speaking first. `madeFor` is the first name the page
 * shows. `made` hears each doc made or changed, so the wake can say it in the message that carries the link.
 */
export function docTools(userId: string, o: { unasked: () => boolean; madeFor?: string; made?: (d: { id: string; url: string; title: string }) => void }): Tool[] {
  return [
    {
      name: 'make_doc',
      description: `Make a doc for the person and get its link: notes to prepare for a meeting or a call, questions to bring, what is known about something they face, each line with its source. ${DOC_GUIDE} event_id is the calendar event it is for, when it is for one, so you never make a second doc for the same event. Made when you started the conversation yourself, it is private, at most ${DOCS_UNASKED_A_DAY} a day, and its title must be plain enough for a locked screen ("Notes for Thursday's call").`,
      input_schema: { type: 'object', properties: { title: { type: 'string' }, doc: DOC, summary: { type: 'string' }, event_id: { type: 'string' } }, required: ['title', 'doc'], additionalProperties: false },
      async run(i) {
        const event = str(i.event_id)
        if (event) {
          const had = await pages.docFor(userId, event)
          if (had) return `They already have a doc for this event: ${had.id} ("${had.title}"). Change it with edit_doc instead.`
        }
        const r = await pages.saveDoc(userId, { title: String(i.title ?? ''), doc: i.doc, ...(str(i.summary) ? { summary: str(i.summary)! } : {}), ...(o.madeFor ? { madeFor: o.madeFor } : {}), unasked: o.unasked(), ...(event ? { sourceRef: event } : {}) })
        if ('refused' in r) return r.refused
        o.made?.({ ...r, title: String(i.title) })
        return `Doc ${r.id}: ${r.url}`
      },
    },
    {
      name: 'edit_doc',
      description: `Change a doc in place (same link): give its id and the whole doc again, with what changed (a meeting moved, an answer came). ${DOC_GUIDE}`,
      input_schema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, doc: DOC, summary: { type: 'string' } }, required: ['id', 'doc'], additionalProperties: false },
      async run(i) {
        const before = await pages.byId(String(i.id))
        if (!before || before.userId !== userId || before.kind !== 'doc') return `There is no doc ${i.id} of theirs.`
        const title = str(i.title) ?? before.title
        const r = await pages.saveDoc(userId, { id: before.id, title, doc: i.doc, ...(i.summary !== undefined ? { summary: String(i.summary) } : before.summary ? { summary: before.summary } : {}) })
        if ('refused' in r) return r.refused
        o.made?.({ ...r, title })
        return `Updated: ${r.url}`
      },
    },
  ]
}

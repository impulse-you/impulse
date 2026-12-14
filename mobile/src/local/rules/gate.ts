// Nothing is spent, sent in the person's name, booked or deleted without their recorded yes, checked here in code. An
// action that needs one is never run by the model or a skill directly: it is stored as a question with its exact
// arguments, shown as a card in the chat, and run by perform() only after the person's tap, once. The model cannot
// reach perform(), so no answer it writes can stand in for the yes.
import { questions, type Option } from '../db/repo'

/** What a yes can run, by kind. Each kind is registered once, by the module that does it. */
type Handler = (args: Record<string, unknown>, questionId: string) => Promise<string | void>
const handlers = new Map<string, Handler>()

export function onYes(kind: string, handler: Handler) {
  handlers.set(kind, handler)
}

/**
 * Asks for a yes. `options[0]` is the yes; "Not yet" is added by the card. Answers the question's id, for the card
 * ({ kind: 'choice', question: id }).
 */
export async function askYes(o: { kind: string; text: string; yes: string; reason?: string; args: Record<string, unknown>; taskId?: string | null; more?: Option[] }): Promise<string> {
  if (!handlers.has(o.kind)) throw new Error(`No action is registered for "${o.kind}".`)
  return questions.add({ kind: o.kind, text: o.text, options: [{ label: o.yes, ...(o.reason ? { reason: o.reason } : {}) }, ...(o.more ?? [])], action: { kind: o.kind, args: o.args }, taskId: o.taskId ?? null })
}

/**
 * Records the person's pick and, for a yes, runs what it was asked for, once. A second tap, a pick of "Not yet" or an
 * answer that arrives twice runs nothing. Answers what the action said, for the chat.
 */
export async function answer(questionId: string, pick: number | null): Promise<{ ran: boolean; said?: string }> {
  if (!(await questions.answer(questionId, pick))) return { ran: false }
  const q = await questions.byId(questionId)
  const action = q?.action as { kind?: string; args?: Record<string, unknown> } | null
  if (pick !== 0 || !action?.kind) return { ran: false }
  const handler = handlers.get(action.kind)
  // Marked used before it runs: if the app stops halfway, it is not run again on the next open.
  if (!handler || !(await questions.use(questionId))) return { ran: false }
  const said = await handler(action.args ?? {}, questionId)
  return { ran: true, ...(said ? { said } : {}) }
}

/** For tests: forgets every registered action. */
export function resetGate() {
  handlers.clear()
}

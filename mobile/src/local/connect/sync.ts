// Learning from new mail, as the hosted Impulse does from Google's push: here it is read when Impulse opens, at most
// every half hour, in the work lane where it never holds up the chat. The first time, only the last week (AGENTS.md:
// nothing of an account's past beyond that); after, only what arrived since. What is kept is a note marked as
// inferred and as Google's, never a health detail, a number or a code (db/repo.ts notes.keep with a source), so
// "Delete imported data" and disconnecting take it all away.
import { notes, settings } from '../db/repo'
import { askJson } from '../model/ask'
import type { LocalModel } from '../model/types'
import { cut } from '../engine/budget'
import { hasGmail, searchMail } from './google'

const EVERY_MS = 30 * 60_000
const SEEN = 'google:mail:after'
const LAST = 'google:mail:last'

const OBSERVE_RULE = `Read new emails a person received. Note only what their assistant should remember to help them: a deadline or a bill due, a booking or a delivery, an appointment, something a real person asked them to do, a change to an account they rely on. One short line each, with the date when there is one ("Electricity bill of $82 due 20 Dec"). Leave out newsletters, promotions, sign-in codes and security alerts, and never note a number that identifies or pays, a code, or anything about health. Usually there is nothing. Answer in JSON.`

export async function learnFromMail(model: LocalModel, now = Date.now()): Promise<number> {
  if (!(await hasGmail())) return 0
  const last = Number((await settings.get(LAST)) ?? 0)
  if (now - last < EVERY_MS) return 0
  await settings.set(LAST, String(now))
  const after = await settings.get(SEEN)
  const mail = await searchMail(after ? `after:${after} -category:promotions -category:social` : 'newer_than:7d -category:promotions -category:social', 15)
  await settings.set(SEEN, String(Math.floor(now / 1000)))
  let kept = 0
  for (let i = 0; i < mail.length; i += 5) {
    const batch = mail.slice(i, i + 5).map((m) => `From ${m.from} on ${m.date}. ${m.subject}. ${cut(m.snippet, 300)}`).join('\n\n')
    const r = await askJson<{ notes: Array<{ text: string; subject?: string }> }>(model, {
      system: OBSERVE_RULE,
      prompt: batch,
      schema: { type: 'object', properties: { notes: { type: 'array', maxItems: 4, items: { type: 'object', properties: { text: { type: 'string', maxLength: 200 }, subject: { type: 'string', maxLength: 60 } }, required: ['text'], additionalProperties: false } } }, required: ['notes'], additionalProperties: false },
      maxTokens: 300,
      lane: 'work',
    })
    for (const n of r.notes) {
      const k = await notes.keep({ kind: 'observation', subject: n.subject ?? null, text: n.text, basis: 'inferred', source: 'google' })
      if ('id' in k) kept++
    }
  }
  return kept
}

// A calculation is a task like any other: the model writes a short Python program from what was asked, Python runs it
// in Impulse's browser (python.ts), and the answer is said from what the program printed, so the numbers are worked
// out rather than guessed. A program that fails is shown its error once to be put right.
import { messages } from '../db/repo'
import { beforeRouting } from '../engine/turn'
import { VOICE } from '../engine/prompts'
import { tidy } from '../engine/skills'
import { askJson } from '../model/ask'
import { theModel } from '../model'
import { ModelError, type LocalModel } from '../model/types'
import { claim, open, release, run } from '../browser/driver'
import { addWorker, startTask, type WorkerResult } from '../work/runner'
import { LOAD_PYTHON, PYODIDE, RUN_MS, runPython, type PyResult } from './python'

export const CODE_RULE = 'Write a short Python program that works out exactly what they asked and prints the answer and the steps a person would want to see, with a currency or unit only when they gave one. Use only numbers from their message and plain Python (the math and datetime modules are fine). Round money to two places. Answer in JSON with the program as code.'
const CODE_SCHEMA = { type: 'object', properties: { code: { type: 'string', maxLength: 3000 } }, required: ['code'], additionalProperties: false } as const
const SAY_RULE = 'Say the answer to what they asked from what the program printed, in a sentence or two, with the numbers exactly as printed. Do not mention the program.'

/** Dates, times and phone numbers: numbers in a message that are never worked with. */
const NOT_SUMS = /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b|\b\d{1,2}(:\d{2})?\s*(am|pm)\b|\b\d{1,2}:\d{2}\b|\+?\d[\d\s-]{7,}\d/gi
/** What other skills are asked to do: a reminder, a note, a booking or an order keeps its own skill. */
const OTHER_JOB = /^\s*(please\s+)?(remind|remember|forget|book|order|buy|plan|schedule|add|send|email|text|call|message|set)\b/i
/** Words that work numbers. "per person" is not one: it is how a budget is said. */
const WORKING = /(\bcalculate|\bcompute|\bwork out|\bsplit\b|\bpercent|%|\binterest\b|\baverage\b|\bsum of\b|\btotal of\b|\btip\b|\bdivided?\b|\bmultipl|\btimes\b|\bplus\b|\bminus\b|\bhow many (days|weeks|months|hours) (between|until|from)\b|\bmonthly payment\b)/i

/**
 * A message that asks for a calculation: two numbers or more that are not dates, times or phone numbers, and either
 * a word that works them or nothing but a sum ("12.5 * 8 + 3", "what's 1234 / 7?"). A request for another job, and
 * a question with only a number in it ("how much is a flight to Paris in May"), are not.
 */
export function asksToCalculate(text: string): boolean {
  if (OTHER_JOB.test(text)) return false
  // Between currencies the rate is today's, which only the web knows: that is research, not a calculation.
  if (/\b(exchange rate|usd|eur|gbp|inr|jpy|aud|cad|dollars?|euros?|pounds?|rupees?|yen)\b.*\b(to|into|in)\b.*\b(usd|eur|gbp|inr|jpy|aud|cad|dollars?|euros?|pounds?|rupees?|yen)\b/i.test(text)) return false
  const plain = text.replace(NOT_SUMS, ' ')
  if ((plain.match(/\d[\d,.]*/g) ?? []).length < 2) return false
  const sum = plain.replace(/^\s*(what\s*(is|'s)|calculate|compute|how much is)\s*/i, '').trim()
  return WORKING.test(plain) || /^[\d\s().,+\-*/×÷^]+\??$/.test(sum)
}

/** Loads Python if it is not there yet, then runs one program, stopping it if it runs too long. */
async function python(code: string): Promise<PyResult> {
  if (!(await run<boolean>('!!window.__impulsePy').catch(() => false))) {
    await open(PYODIDE.home)
    await run(LOAD_PYTHON, 120_000)
  }
  try {
    return await run<PyResult>(runPython(code), RUN_MS)
  } catch {
    // Still running: loading the page again ends it, and Python is loaded afresh next time.
    await open(PYODIDE.home)
    return { out: '', error: `The calculation did not finish within ${RUN_MS / 1000} seconds.` }
  }
}

export async function calculate(model: LocalModel, question: string): Promise<string> {
  const write = (extra = '') => askJson<{ code: string }>(model, { system: CODE_RULE, prompt: `They asked: ${question}${extra}`, schema: CODE_SCHEMA, maxTokens: 700, temperature: 0.1, lane: 'work' })
  let code = (await write()).code
  let got = await python(code)
  if (got.error) {
    code = (await write(`\n\nThis program failed:\n${code}\n\nWith this error:\n${got.error}\n\nWrite it again so it works.`)).code
    got = await python(code)
  }
  if (got.error || !got.out.trim()) return "I couldn't work that out reliably. Could you give me the numbers again, plainly?"
  return tidy(await model.ask({ system: VOICE, prompt: `They asked: ${question}\n\nThe program printed:\n${got.out}\n\n${SAY_RULE}`, maxTokens: 250, temperature: 0.2, lane: 'work' }))
}

export async function calculateWorker(model: LocalModel, t: { id: string; goal: string }): Promise<WorkerResult | { waiting: string }> {
  if (!claim(t.id, 'Working it out')) return { waiting: 'I am using the browser for another task. I will work this out as soon as it is free.' }
  try {
    return { result: await calculate(model, t.goal) }
  } finally {
    release(t.id)
  }
}

addWorker('calculate', async (t) => {
  const model = await theModel()
  if (!model) throw new ModelError('unavailable', 'The model is not ready yet.')
  return calculateWorker(model, t)
})

/** A calculation is worked out as a task, answered at once with its card. */
beforeRouting(async (text, messageId) => {
  if (!asksToCalculate(text) || ((await messages.row(messageId))?.files.length ?? 0) > 0) return undefined
  const asked = text.trim().replace(/\?$/, '')
  const title = (asked.charAt(0).toUpperCase() + asked.slice(1)).slice(0, 80)
  const id = await startTask({ title, goal: text.trim(), kind: 'calculate', messageId })
  return [{ text: "I'll work that out exactly and tell you here.", card: { kind: 'task', task: id } }]
})

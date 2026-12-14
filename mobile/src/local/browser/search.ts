// Searching the web from the phone, as a fixed procedure that code runs and the model helps with three small jobs:
// it writes the query, picks up to three results, and answers from the passages code took from those pages. No key
// is needed: the person's own browser opens a results page as they would. Google comes first, then Bing, Brave and
// DuckDuckGo, each tried when the one before shows a human check or nothing. Google and DuckDuckGo refuse many
// browsers that are not a person's own (2026-12-15), so a page that showed a check is skipped for the rest of the day.
// The reader knows Google's, Bing's and DuckDuckGo's layouts, and falls back to any page's outbound links, so a change
// of layout weakens the search without breaking it.
import { queryWords } from '@shared/terms'
import { askJson } from '../model/ask'
import { theModel } from '../model'
import { ModelError, type LocalModel } from '../model/types'
import { cut, roomFor } from '../engine/budget'
import { gather } from '../engine/context'
import { VOICE } from '../engine/prompts'
import { tidy } from '../engine/skills'
import { fit } from '../engine/budget'
import { claim, open, release, run } from './driver'
import { PAGE_TEXT, READ_RESULTS } from './scripts'
import { settings, type Task } from '../db/repo'
import type { WorkerResult } from '../work/runner'

export interface Result { title: string; url: string; snippet: string }

export const SEARCH_URLS = [
  (q: string) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  (q: string) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  (q: string) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
  (q: string) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
]

/** The paragraphs of a page most about the question, within `max` characters, in the page's order. */
export function passages(text: string, question: string, max: number): string {
  const want = new Set(queryWords(question))
  const paras = text.split(/\n+/).map((p, at) => ({ p: p.trim(), at })).filter((x) => x.p.length > 12)
  const scored = paras.map((x) => {
    const hits = queryWords(x.p).filter((w) => want.has(w)).length
    // The page's opening lines count a little more, but only when they are on the question at all.
    return { ...x, score: hits ? hits + (x.at < 3 ? 1 : 0) : 0 }
  }).sort((a, b) => b.score - a.score || a.at - b.at)
  const kept: Array<{ p: string; at: number }> = []
  let used = 0
  for (const x of scored) {
    if (x.score === 0 && kept.length) break
    if (used + x.p.length > max) continue
    kept.push(x)
    used += x.p.length + 1
  }
  return kept.sort((a, b) => a.at - b.at).map((x) => x.p).join('\n')
}

export interface Found { question: string; sources: Array<{ title: string; url: string; text: string }>; captcha?: boolean }

/** Searches and reads: the query, the results, up to three pages' passages on the question. */
/** The web addresses a request names, at most three: those pages are read, not searched for. */
export const linksIn = (text: string) => [...new Set(text.match(/https?:\/\/[^\s<>"')\]]+/g) ?? [])].map((u) => u.replace(/[.,;:!?]+$/, '')).slice(0, 3)

/** Reads the pages a request links to, keeping what matches it. */
async function readLinks(model: LocalModel, question: string, links: string[], signal?: AbortSignal): Promise<Found> {
  const sources: Found['sources'] = []
  const each = Math.floor((roomFor(model.window, 600) - 2000) / links.length)
  for (const url of links) {
    if (signal?.aborted) throw new ModelError('stopped', 'Paused.')
    try {
      await open(url)
      const page = await run<{ title: string; text: string }>(PAGE_TEXT)
      sources.push({ title: page.title || new URL(url).host, url, text: passages(page.text, question, each) })
    } catch {
      sources.push({ title: url, url, text: '(This page could not be read.)' })
    }
  }
  return { question, sources }
}

export async function findOut(model: LocalModel, question: string, signal?: AbortSignal): Promise<Found> {
  const links = linksIn(question)
  if (links.length) return readLinks(model, question, links, signal)
  const q = await askJson<{ query: string }>(model, {
    system: 'Write the web search query that best finds the answer, in a few words, the way a person types it into a search box. Answer in JSON.',
    prompt: `It is ${new Date().toDateString()}.\n\nWhat they want: ${cut(question, 1500)}`,
    schema: { type: 'object', properties: { query: { type: 'string', maxLength: 120 } }, required: ['query'], additionalProperties: false },
    maxTokens: 60,
    lane: 'work',
  })
  let r: { captcha: boolean; results: Result[] } = { captcha: false, results: [] }
  let checked = false
  const today = new Date().toISOString().slice(0, 10)
  for (const url of SEARCH_URLS) {
    const host = new URL(url('x')).host
    if ((await settings.get(`search:checked:${host}`)) === today) continue
    await open(url(q.query))
    r = await run<{ captcha: boolean; results: Result[] }>(READ_RESULTS).catch(() => ({ captcha: false, results: [] }))
    if (r.results.length) break
    if (r.captcha) {
      checked = true
      await settings.set(`search:checked:${host}`, today)
    }
  }
  if (!r.results.length) return { question, sources: [], ...(checked ? { captcha: true } : {}) }
  const list = r.results.map((x, i) => `${i + 1}. ${x.title} (${new URL(x.url).host})\n${cut(x.snippet, 200)}`).join('\n')
  const picked = await askJson<{ picks: number[] }>(model, {
    system: 'Pick the search results most likely to answer the question, best first, at most three. Prefer official and well known sources. Answer in JSON with their numbers.',
    prompt: `Question: ${cut(question, 800)}\n\nResults:\n${list}`,
    schema: { type: 'object', properties: { picks: { type: 'array', items: { type: 'integer' }, maxItems: 3 } }, required: ['picks'], additionalProperties: false },
    maxTokens: 40,
    lane: 'work',
  })
  const chosen = [...new Set(picked.picks)].map((n) => r.results[n - 1]).filter((x): x is Result => !!x).slice(0, 3)
  const sources: Found['sources'] = []
  const each = Math.floor((roomFor(model.window, 600) - 2000) / Math.max(1, chosen.length))
  for (const res of chosen.length ? chosen : r.results.slice(0, 2)) {
    if (signal?.aborted) throw new ModelError('stopped', 'Paused.')
    try {
      await open(res.url)
      const page = await run<{ title: string; text: string }>(PAGE_TEXT)
      const text = passages(page.text, question, each)
      sources.push({ title: page.title || res.title, url: res.url, text: text || res.snippet })
    } catch {
      sources.push({ title: res.title, url: res.url, text: res.snippet })
    }
  }
  return { question, sources }
}

/** Answers a question from what was found, as Impulse, with where each part came from. */
export async function answerFrom(model: LocalModel, found: Found, rule: string, maxTokens = 600): Promise<string> {
  const g = await gather(found.question, { recent: 2 })
  const read = found.sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.text}`).join('\n\n')
  const prompt = fit([g.parts[0]!, g.parts[2]!, { title: 'What you found on the web', text: read || '(nothing found)', max: 20000 }, { title: 'What they asked', text: found.question, max: 2000, keep: true }, { text: rule, max: 600, keep: true }], roomFor(model.window, maxTokens) - VOICE.length)
  const text = tidy(await model.ask({ system: VOICE, prompt, maxTokens, temperature: 0.3, lane: 'work' }))
  const links = found.sources.map((s) => s.url).filter(Boolean)
  return links.length ? `${text}\n\n${links.slice(0, 3).join('\n')}` : text
}

const ANSWER_RULE = 'Answer their question from what you found, as Impulse, in a few short sentences: the answer first, then the details they would want next. Say plainly if what you found does not answer it. Do not mention the numbers in brackets.'
const PLAN_RULE = 'Write what they asked for (a plan, a comparison, a list of options) from what you found and what you know about them. Short paragraphs or a few lines, no headings, the most useful first, with prices, times and names where you have them. Say plainly what you could not check.'

/** Research and plans: search, read, write. */
export function researchWorker(kind: 'research' | 'plan') {
  return async (t: Task, signal: AbortSignal): Promise<WorkerResult | { waiting: string }> => {
    const model = await theModel()
    if (!model) throw new ModelError('unavailable', 'The model is not ready yet.')
    if (!claim(t.id, t.title)) return { waiting: 'I am using the browser for another task. I will start this one as soon as it is free.' }
    try {
      const found = await findOut(model, t.goal, signal)
      if (found.captcha) return { waiting: 'The search page wants to check I am a person. Open the browser, take over, and pass its check, then hand it back.' }
      return { result: await answerFrom(model, found, kind === 'plan' ? PLAN_RULE : ANSWER_RULE, kind === 'plan' ? 900 : 500) }
    } finally {
      release(t.id)
    }
  }
}

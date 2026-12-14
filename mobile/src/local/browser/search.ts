// Searching the web from the phone, as a fixed procedure that code runs and the model helps with three small jobs:
// it writes the query, picks up to three results, and answers from the passages code took from those pages. The
// results page is DuckDuckGo's plain one, which needs no key; one reader knows its layout, and a general one ranks any
// page's outbound links, so a change of layout weakens the search without breaking it. A page with a human check is
// handed to the person, like any other.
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
import { PAGE_TEXT } from './scripts'
import type { Task } from '../db/repo'
import type { WorkerResult } from '../work/runner'

export interface Result { title: string; url: string; snippet: string }

export const SEARCH_URL = (q: string) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`

/** Reads a results page: DuckDuckGo's own layout first, else any page's links that lead elsewhere. */
export const READ_RESULTS = `(() => {
  const clean = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
  const real = (href) => { try { const u = new URL(href, location.href); const to = u.searchParams.get('uddg'); return to ? decodeURIComponent(to) : u.href; } catch (e) { return ''; } };
  let out = Array.from(document.querySelectorAll('.result')).map((r) => {
    const a = r.querySelector('a.result__a');
    return a ? { title: clean(a.innerText), url: real(a.getAttribute('href')), snippet: clean(r.querySelector('.result__snippet')?.innerText) } : null;
  }).filter((x) => x && x.url && !/duckduckgo\\.com\\/y\\.js/.test(x.url));
  if (!out.length) {
    const host = location.host;
    out = Array.from(document.querySelectorAll('a[href]')).map((a) => ({ title: clean(a.innerText), url: real(a.getAttribute('href')), snippet: clean(a.closest('li,div,article')?.innerText).slice(0, 300) }))
      .filter((x) => x.title.length > 15 && /^https?:/.test(x.url) && !x.url.includes(host));
  }
  const seen = new Set();
  return { captcha: /are you a (human|robot)|unusual traffic|anomaly/i.test(document.body ? document.body.innerText.slice(0, 2000) : ''), results: out.filter((x) => !seen.has(x.url) && seen.add(x.url)).slice(0, 10) };
})()`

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
export async function findOut(model: LocalModel, question: string, signal?: AbortSignal): Promise<Found> {
  const q = await askJson<{ query: string }>(model, {
    system: 'Write the web search query that best finds the answer, in a few words, the way a person types it into a search box. Answer in JSON.',
    prompt: `It is ${new Date().toDateString()}.\n\nWhat they want: ${cut(question, 1500)}`,
    schema: { type: 'object', properties: { query: { type: 'string', maxLength: 120 } }, required: ['query'], additionalProperties: false },
    maxTokens: 60,
    lane: 'work',
  })
  await open(SEARCH_URL(q.query))
  const r = await run<{ captcha: boolean; results: Result[] }>(READ_RESULTS)
  if (r.captcha) return { question, sources: [], captcha: true }
  if (!r.results.length) return { question, sources: [] }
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
  const links = found.sources.map((s) => s.url)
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

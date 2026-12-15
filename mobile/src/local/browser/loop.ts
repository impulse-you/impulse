// A task in the browser, step by step: read the page, show the model what it can act on (see.ts), take the one
// action it picks, wait for the page, again, until it says the goal is done or it needs the person. Code holds every
// rule the model cannot be trusted with:
// - a password, card or code field is never filled by Impulse: the page is handed to the person;
// - a human check is handed to the person;
// - the same action on the same page twice is a loop: the person is asked;
// - a button that pays or books is never pressed on the model's word. Its total is read off the page, the person is
//   asked with a card, and only their tap (rules/gate.ts) lets code press it, once, within 30 minutes, for no more
//   than they said yes to (shared/purchase.ts, the server's own rule). The page is then read to say what happened.
import { getLocales } from 'expo-localization'
import { APPROVAL_HOLDS_MS, PAY_BUTTON, pageTotal } from '@shared/purchase'
import { formatMoney } from '@shared/money'
import { tasks, type Task } from '../db/repo'
import { askJson } from '../model/ask'
import { theModel } from '../model'
import { ModelError } from '../model/types'
import { notes } from '../db/repo'
import { askYes, onYes } from '../rules/gate'
import { kickWork, type WorkerResult } from '../work/runner'
import { progressBackground } from '../work/background'
import { cut, roomFor } from '../engine/budget'
import { claim, currentUrl, open, release, run, settle, takenOver } from './driver'
import { ACT, PAGE_TEXT, READ_PAGE, type Action, type Page } from './scripts'
import { seePage } from './see'

/** The most steps one task takes before it asks the person how to go on. */
export const MAX_STEPS = 30

export const STEP_RULE = `You use a web browser for a person, one step at a time, toward their goal. Each step you see the page: numbered things you can act on, and what the page says. Pick the one next action that moves toward the goal.
Actions:
- click: press a link or button. id is its number in brackets.
- type: put words into a field. id is its number in brackets. submit true presses Enter after.
- select: pick an option in a list. id is its number in brackets, text the option's words.
- scroll: see more of the page.
- back: go back a page.
- open: go to an address you are sure of.
- ask: you need something only the person knows or must decide (which one, a size, a date). Write the question in answer.
- done: the goal is reached, or the page already shows what they wanted. Write what you found or did in answer, plainly, with the details that matter (prices, times, names).
Never type into a field marked (the person fills this in). Never press a button that pays or places an order unless the goal says to buy or book; it will be checked with the person first. Answer in JSON.`

const STEP_SCHEMA = {
  type: 'object',
  properties: {
    thought: { type: 'string', maxLength: 200 },
    action: { type: 'string', enum: ['click', 'type', 'select', 'scroll', 'back', 'open', 'ask', 'done'] },
    id: { type: 'integer' },
    text: { type: 'string', maxLength: 300 },
    submit: { type: 'boolean' },
    url: { type: 'string', maxLength: 300 },
    answer: { type: 'string', maxLength: 1200 },
  },
  required: ['thought', 'action'],
  additionalProperties: false,
}

type Step = { thought: string; action: string; id?: number; text?: string; submit?: boolean; url?: string; answer?: string }
interface State {
  /** The steps taken, as said to the model. */
  did?: string[]
  /** Where the work was (to go back to it after the app was stopped). */
  url?: string
  /** Actions already taken on this page: a third repeat is a loop. */
  seen?: Record<string, number>
  /** Answers in a row that named nothing on the page. */
  misses?: number
  /** A payment waiting for, or holding, the person's yes. */
  pay?: { questionId: string; label: string; total: number; currency: string; url: string; approvedAt?: string; pressedAt?: string }
}

const own = (): string => getLocales()[0]?.currencyCode ?? 'USD'

/** Where to start: an address in the goal, else a search for it. */
export function startFor(goal: string): string {
  const url = goal.match(/https?:\/\/[^\s"')]+/)?.[0]
  return url ?? `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cut(goal, 200))}`
}

export async function browse(t: Task, signal: AbortSignal): Promise<WorkerResult | { waiting: string }> {
  const model = await theModel()
  if (!model) throw new ModelError('unavailable', 'The model is not ready yet.')
  if (!claim(t.id, t.title)) return { waiting: 'I am using the browser for another task. I will start this one as soon as it is free.' }
  const st: State = { ...(t.state as State | null) }
  const save = () => tasks.set(t.id, { state: st as Record<string, unknown> })
  try {
    if (takenOver()) return { waiting: 'You have the page now. Hand it back when you are done and I will carry on.' }
    if (st.pay?.approvedAt) return await pay(t, st, save)
    if (!st.url) {
      st.url = startFor(t.goal)
      await save()
    }
    if (currentUrl() !== st.url) await open(st.url)
    const known = (await notes.search(t.goal, 5)).map((n) => `- ${n.text}`).join('\n')
    for (let step = (st.did?.length ?? 0) + 1; step <= MAX_STEPS; step++) {
      if (signal.aborted) throw new ModelError('stopped', 'Paused.')
      const page = await run<Page>(READ_PAGE)
      if (page.captcha) return { waiting: 'The site wants to check I am a person. Open the browser, take over, and pass its check, then hand it back.' }
      const room = roomFor(model.window, 500) - STEP_RULE.length - 1200
      const prompt = [
        `Their goal: ${t.goal}`,
        known ? `What you know about them that may help:\n${known}` : '',
        st.did?.length ? `What you did so far:\n${st.did.slice(-8).join('\n')}` : '',
        seePage(page, t.goal, room),
      ].filter(Boolean).join('\n\n')
      const s = await askJson<Step>(model, { system: STEP_RULE, prompt, schema: STEP_SCHEMA, maxTokens: 500, lane: 'work', signal })
      if (s.action === 'done') return { result: s.answer?.trim() || 'Done.' }
      if (s.action === 'ask') return { waiting: s.answer?.trim() || 'I need you to decide something to go on.' }
      const item = s.id !== undefined ? page.items.find((i) => i.id === s.id) : undefined
      if ((s.action === 'click' || s.action === 'type' || s.action === 'select') && !item) {
        // A small model can answer "click" with no number, again and again. Each miss is said back to it plainly, and
        // a third in a row stops the task for the person instead of spending minutes on nothing.
        st.misses = (st.misses ?? 0) + 1
        const said = s.id === undefined ? `chose ${s.action} without the number of what to ${s.action}. Give the number in brackets.` : `tried ${s.action} on ${s.id}, which is not on the page.`
        st.did = [...(st.did ?? []), `Step ${step}: ${said}`]
        await save()
        if (st.misses >= 3) return { waiting: 'I am stuck on this page and cannot tell what to press. Open the task to see the page, or tell me another way to go about it.' }
        continue
      }
      st.misses = 0
      if (s.action === 'type' && item?.secret) return { waiting: `The site needs your ${/pass/i.test(item.label) ? 'password' : /card|cvv|cvc|security/i.test(item.label) ? 'card details' : 'details'} in "${item.label}". Open the browser, take over, fill it in, and hand it back.` }
      if (s.action === 'click' && item && PAY_BUTTON.test(item.label.normalize('NFC'))) return await askToPay(t, st, page, item.label, save)
      const key = `${page.url.split('?')[0]}|${s.action}|${s.id ?? ''}|${s.text ?? ''}`
      st.seen = { ...(st.seen ?? {}), [key]: (st.seen?.[key] ?? 0) + 1 }
      if (st.seen[key]! >= 3) return { waiting: 'I keep trying the same thing on this page and it is not working. Could you take a look, or tell me another way?' }
      const action: Action | undefined =
        s.action === 'click' ? { do: 'click', id: s.id! }
        : s.action === 'type' ? { do: 'type', id: s.id!, text: s.text ?? '', submit: !!s.submit }
        : s.action === 'select' ? { do: 'select', id: s.id!, text: s.text ?? '' }
        : s.action === 'scroll' ? { do: 'scroll' }
        : s.action === 'back' ? { do: 'back' }
        : s.action === 'open' && s.url && /^https?:\/\//i.test(s.url) ? { do: 'open', url: s.url }
        : undefined
      if (!action) continue
      const r: { done?: boolean; error?: string } = await run<{ done?: boolean; error?: string }>(ACT(action)).catch(() => ({ done: true }))
      await settle()
      st.url = (await run<{ url: string }>('({ url: location.href })').catch(() => ({ url: st.url! }))).url
      const what = `Step ${step}: ${s.thought}${r.error ? ` (it failed: ${r.error})` : ''}`
      st.did = [...(st.did ?? []), what].slice(-20)
      await save()
      await tasks.step(t.id, s.thought)
      await progressBackground(s.thought, step, MAX_STEPS)
    }
    return { waiting: 'This is taking more steps than I expected. Tell me if I should keep going, or open the browser to see where I am.' }
  } finally {
    const now = await tasks.byId(t.id)
    if (!now || now.status !== 'waiting_on_user') release(t.id)
  }
}

/** A button that pays: its total is read off the page and the person is asked, with a card. */
async function askToPay(t: Task, st: State, page: Page, label: string, save: () => Promise<void>): Promise<{ waiting: string }> {
  const currency = own()
  const total = pageTotal(page.texts.join('\n'), label, currency)
  if (total === undefined) return { waiting: 'I am at the last step, but I cannot read the order total on this page, so I will not pay. Open the browser to check it, and finish it yourself if it looks right.' }
  const site = new URL(page.url).host.replace(/^www\./, '')
  const amount = formatMoney(total, currency)
  const questionId = await askYes({ kind: 'pay', text: `Pay ${amount} at ${site} for ${t.title}?`, yes: `Pay ${amount}`, reason: `By pressing "${label}" on ${site}.`, args: { taskId: t.id }, taskId: t.id })
  st.pay = { questionId, label, total, currency, url: page.url }
  await save()
  return { waiting: `Waiting for your yes to pay ${amount} at ${site}.` }
}

onYes('pay', async (args, questionId) => {
  const t = await tasks.byId(String(args.taskId))
  const st = (t?.state ?? {}) as State
  if (!t || st.pay?.questionId !== questionId) return 'That payment is no longer waiting.'
  st.pay.approvedAt = new Date().toISOString()
  await tasks.set(t.id, { state: st as Record<string, unknown>, status: 'running', waitingFor: null })
  void kickWork()
  return 'Thanks. Paying now.'
})

/** Presses the pay button once, with the yes still fresh and the total no higher, then reads what happened. */
async function pay(t: Task, st: State, save: () => Promise<void>): Promise<WorkerResult | { waiting: string }> {
  const p = st.pay!
  if (p.pressedAt) return confirm()
  if (Date.now() - Date.parse(p.approvedAt!) > APPROVAL_HOLDS_MS) {
    st.pay = undefined
    await save()
    return { waiting: 'Your yes is more than 30 minutes old, so I did not pay. Ask me again when you are ready.' }
  }
  if (currentUrl().split('?')[0] !== p.url.split('?')[0]) await open(p.url)
  const page = await run<Page>(READ_PAGE)
  const button = page.items.find((i) => i.label === p.label)
  const now = button ? pageTotal(page.texts.join('\n'), button.label, p.currency) : undefined
  if (!button || now === undefined) return { waiting: 'The checkout page changed, so I did not pay. Open the browser to see where it is.' }
  if (now > p.total + 1) {
    st.pay = undefined
    await save()
    return { waiting: `The total went up from ${formatMoney(p.total, p.currency)} to ${formatMoney(now, p.currency)}, so I did not pay. Tell me if I should ask again.` }
  }
  // Marked before pressing: if the app stops in between, it is never pressed a second time.
  p.pressedAt = new Date().toISOString()
  await save()
  await run(ACT({ do: 'click', id: button.id }))
  await settle()
  return confirm()

  async function confirm(): Promise<WorkerResult> {
    const model = await theModel()
    const text = await run<{ url: string; text: string }>(PAGE_TEXT).catch(() => ({ url: '', text: '' }))
    if (!model || !text.text) return { result: `I pressed "${p.label}". I could not read the page after, so please check your orders on the site.` }
    const r = await askJson<{ placed: boolean; detail: string }>(model, {
      system: 'Read a web page shown right after someone pressed a button to pay or place an order. Say whether it shows the order or booking went through, and give the details that matter (an order number, the total, a delivery or booking time). Answer in JSON.',
      prompt: cut(text.text, 9000),
      schema: { type: 'object', properties: { placed: { type: 'boolean' }, detail: { type: 'string', maxLength: 600 } }, required: ['placed', 'detail'], additionalProperties: false },
      maxTokens: 300,
      lane: 'work',
    })
    return r.placed ? { result: r.detail } : { result: `I pressed "${p.label}", but the page does not show the order went through. ${r.detail} Please check your orders on the site before trying again.`, failed: true }
  }
}

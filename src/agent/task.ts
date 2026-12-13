// A task: one piece of real work for one person, run by a task agent with
// the person's own browser, a private computer and the vault.
//
// Hard rules, enforced here in code rather than in the prompt:
// - Payment and order buttons cannot be clicked until the person has
//   approved that purchase (item, seller, total); place_order then uses the
//   approval once.
// - A task that says it booked, ordered or paid is checked against the page
//   before it reports (R15.3).
// - A task is never retried automatically after a crash: it may have placed
//   an order. The person is told and the agent checks first.
import { identifying, notKept } from '../memory/sensitive.ts'
import { randomUUID } from 'node:crypto'
import { leaving } from '../replica.ts'
import { q } from '../db/pool.ts'
import { allow, ceilings, commandRefused, windows } from '../safety/limits.ts'
import type { Tool } from './claude.ts'
import { decide, runAgent } from './claude.ts'
import { PAGE_DETAILS_ASK, PAGE_DETAILS_FULL_SCHEMA, PAGE_DETAILS_SCHEMA, PAGE_DETAILS_SYSTEM, pastOrdersText, recordPlaced, unrecorded, type PageDetails } from '../orders/ledger.ts'
import { events, memory, messages, questions, tasks, users, type Job, type Task, type User, jobs, STRANDED } from '../db/repo.ts'
import { guardFor } from '../safety/monitor.ts'
import { ON_ITS_OWN, addedIn } from './policy.ts'
import { docTools } from '../pages/doctools.ts'
import { keptOn, onlyOn } from './kept.ts'
import { browserTools, locate, openSession, outline, type BrowserSession, type VaultFill } from './browser.ts'
import { e2b } from '../computer/machines.ts'
import { TASK_SYSTEM } from './prompts.ts'
import { computerFor } from './screen.ts'
import { config } from '../config.ts'
import { sendToUser, route, threadOf } from './outbox.ts'
import { createLink } from './links.ts'
import { getObject, putObject } from '../storage/r2.ts'
import { safeName } from '../storage/keys.ts'
import { mediaUrl } from '../storage/media.ts'
import { PAGE_GUIDE, pages } from '../pages/pages.ts'
import { pageDataTool } from '../pages/store.ts'
import { guideText, PRIORITIES, readGuide } from '../pages/guide.ts'
import { captureListing, listingOf } from './listing.ts'
import type { BrowserLease } from '../computer/e2b.ts'
import { known, recallTool } from '../memory/recall.ts'
import { selfLine } from '../voice/persona.ts'
import { aheadCovers } from './ahead.ts'
import { currencyInfo, currencyOfCountry, formatMoney, limitCurrency, moneyIn, priceOf } from '../money.ts'
import { eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { browserSessions } from '../db/schema.ts'
import { personaFor } from '../voice/voices.ts'
import { afterRun } from '../improve/runs.ts'
import { generalLessons, siteLessons } from '../improve/lessons.ts'
import type { ElementHandle, Locator, Page } from 'playwright-core'

/** The vault as a task sees it: item names, and server-side filling. Set by src/vault. */
export interface TaskVault {
  list(userId: string): Promise<string>
  fill: (userId: string) => VaultFill
  /** Makes and saves a password for an account the agent creates (an Agent item). */
  newLogin(userId: string, label: string, site: string, username: string): Promise<{ id: string; password: string }>
  /** Saves an authenticator setup key into a login (R5.5). */
  saveTotp(userId: string, itemId: string, secret: string): Promise<void>
  /** Forgets a CVV once its checkout is done. */
  forgetCvv(userId: string, cardId: string): void
  /** A vault card's name, last four digits and whether its security code is saved. */
  card(userId: string, cardId: string): Promise<{ label: string; last4: string; cvv: boolean } | undefined>
  /** The vault cards with a saved security code that end in these four digits. */
  cvvCardsEnding(userId: string, last4: string): Promise<string[]>
}
let vault: TaskVault | undefined
export function setTaskVault(v: TaskVault | undefined) {
  vault = v
}

/** Extra task tool groups (connectors, email, people). `run.stop` ends the run, for a tool that waits on the person. */
type TaskToolFactory = (user: User, task: Task, run: { stop(): void }) => Tool[] | Promise<Tool[]>
const extraTaskTools: TaskToolFactory[] = []
export function addTaskTools(f: TaskToolFactory) {
  extraTaskTools.push(f)
}

/**
 * How a control is pressed. A click and Enter press buttons and links, and Enter in a field also submits its
 * form. Space presses only a button. Any other key presses nothing. 'form' is the control's form being
 * submitted, judged by its submit buttons alone.
 */
type Press = 'click' | 'enter' | 'space' | 'form'

/**
 * What pressing a control would say yes to, as a person sees it: its text, value, aria-label and title, and for
 * Enter its form's submit buttons too, since Enter in a field submits the form. A label stands for the control
 * it names, since clicking it presses that control. Enter in a text box only starts a new line, Space only
 * presses a button, and the page itself is no control. Runs in the page, so it uses nothing from outside itself.
 */
function pressLabel(n: Element, how: Press): string {
  if (n === document.body || n === document.documentElement) return ''
  const say = (x: Element) => [(x as HTMLElement).innerText, (x as HTMLInputElement).value, x.getAttribute('aria-label'), x.getAttribute('title')].filter(Boolean).join(' ')
  const named = (n.closest('label') as HTMLLabelElement | null)?.control
  const target = (named && named !== n ? named : null) ?? n.closest('button, a, [role=button], input[type=submit], input[type=button], input[type=image]') ?? n
  if (how === 'enter' && (target instanceof HTMLTextAreaElement || (target as HTMLElement).isContentEditable)) return ''
  if (how === 'space' && !target.matches('button, [role=button], input[type=submit], input[type=button], input[type=image]')) return ''
  let s = how === 'form' ? '' : say(target)
  const form = (target as HTMLInputElement).form ?? target.closest('form')
  if ((how === 'enter' || how === 'form') && form) form.querySelectorAll('button:not([type=button]), input[type=submit]').forEach((b) => (s += ' ' + say(b)))
  return s
}

/** What a control says when clicked, or, with `viaSubmit`, when Enter is pressed in it. */
export async function controlLabel(el: Locator, viaSubmit: boolean | 'form'): Promise<string> {
  const how: Press = viaSubmit === 'form' ? 'form' : viaSubmit ? 'enter' : 'click'
  return el.evaluate(pressLabel, how, { timeout: 5000 }).catch(() => '')
}

/**
 * Holds back, while `act` runs, any submit of the form a control is in. Choosing an option never submits by
 * itself, but a page may submit its form when a dropdown changes. Returns whether a submit was held back.
 * A page that navigates by script on change, or calls form.submit(), which fires no submit event, is not
 * caught here.
 */
export async function holdingSubmit(el: Locator, act: () => Promise<void>): Promise<boolean> {
  const key = `__impulseHold${Math.random().toString(36).slice(2)}`
  await el.evaluate((n, key) => {
    const form = (n as HTMLSelectElement).form ?? n.closest('form')
    const w = n.ownerDocument.defaultView as unknown as Record<string, unknown> & Window
    const hold = { held: false, on: (e: Event) => {
      if (e.target !== form) return
      e.preventDefault()
      e.stopImmediatePropagation()
      hold.held = true
    } }
    w.addEventListener('submit', hold.on, true)
    w[key] = hold
  }, key, { timeout: 5000 })
  let held = true
  try {
    await act()
    // A page may submit a moment after the change, from a timer or a promise.
    await el.page().waitForTimeout(400)
  } finally {
    // The listener must not outlive the call: place_order presses this same form once the person says yes.
    held = await el.evaluate((n, key) => {
      const w = n.ownerDocument.defaultView as unknown as Record<string, { held: boolean; on: EventListener } | undefined> & Window
      const hold = w[key]
      if (!hold) return true
      w.removeEventListener('submit', hold.on, true)
      delete w[key]
      return hold.held
    }, key, { timeout: 5000 }).catch(() => true)
  }
  return held
}

/**
 * Whether a total may be paid without asking: within the person's per-purchase limit, and clearly in the limit's own
 * currency. A total in another currency, or in two, or with a sign shared by several ("$" to someone who pays in
 * rupees), is never counted.
 */
export function withinNoAskLimit(total: string, user: Pick<User, 'country' | 'autopayLimit' | 'autopayCurrency'>): boolean {
  if (!user.autopayLimit) return false
  const currency = limitCurrency(user)
  const p = priceOf(total, currency)
  // A limit set before currencies were kept may be above the cap of the currency it is read in: the cap holds.
  return !!p && p.currency === currency && p.amount > 0 && p.amount <= Math.min(user.autopayLimit, currencyInfo(currency).max)
}

/**
 * The labels of what a page has chosen: its checked radio buttons and boxes, the options picked in its lists, and
 * anything marked as the chosen one of a group. How the page will be paid is among them. Runs in the page, so it
 * uses nothing from outside itself.
 */
function chosenLabels(): string[] {
  const say = (n: Element | null | undefined) => ((n as HTMLElement | null)?.innerText ?? n?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  const out: string[] = []
  document.querySelectorAll('input[type=radio]:checked, input[type=checkbox]:checked, [role=radio][aria-checked=true], [role=option][aria-selected=true], select').forEach((n) => {
    if (n instanceof HTMLSelectElement) return void out.push(say(n.selectedOptions[0]))
    const labels = [...((n as HTMLInputElement).labels ?? [])].map(say).join(' ')
    out.push(labels || n.getAttribute('aria-label') || say(n.closest('label, li, [role=radio], [role=option]')) || say(n.parentElement))
  })
  return out
}

// A balance the person tops up themselves, and the ways to pay that are not one: any card but a gift card, by
// name or by its last digits, and the other ways a page offers.
const BALANCE = /\b(wallet|balance|gift ?card|store credit)\b/i
const NOT_BALANCE = /(?<!\bgift\s?)\bcards?\b|\b(visa|master ?card|amex|american express|rupay|discover|maestro|diners|debit|ending (in|with)|upi|net ?banking|paypal|klarna|afterpay|apple pay|google pay|cash)\b|[*•x]{2,}\s?\d{4}/i

/**
 * Whether the page has a store wallet or a gift card balance chosen as the way to pay, and nothing else that pays.
 * A card chosen beside a balance, nothing chosen at all, or a page that cannot be read is no: then the person is
 * asked, as for any purchase.
 */
export async function paysFromBalance(page: Page): Promise<boolean> {
  const chosen = await page.evaluate(chosenLabels).catch(() => [] as string[])
  return chosen.some((l) => BALANCE.test(l) && !NOT_BALANCE.test(l)) && !chosen.some((l) => NOT_BALANCE.test(l))
}

/** How long a yes to a purchase holds: past it, the person is asked again before anything is paid. */
export const APPROVAL_HOLDS_MS = 30 * 60_000

/** What a card approval promises about the bank's own step, whichever it turns out to be. */
const BANK_ASKS = "If your bank asks for a code or for an approval in its app, I'll tell you."

/** A button that says it leads on to the payment step and does not itself pay: "Proceed to Pay", "Continue to payment". */
export const TO_PAYMENT = /^\s*(proceed|continue|go|next)\b[^\n]{0,20}\b(pay|payment|checkout)\b/i

/** A date of birth as a form asks it in words ("2 April 1990"): the person's own, from their account. */
const bornOn = (d: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${d}T00:00:00Z`))

/** Whether this task holds the person's yes, still fresh and not yet spent on an order, to a purchase paid with this vault card. */
async function yesForCard(userId: string, taskId: string, cardId: string): Promise<boolean> {
  // Bounded by when it was asked, so the per-person index on questions serves it.
  const rows = await q(`SELECT 1 FROM questions WHERE user_id = $1 AND created_at > now() - interval '2 days' AND task_id = $2 AND kind = 'purchase'
    AND answer IS TRUE AND answered_at > now() - $4 * interval '1 millisecond' AND meta->>'cardItemId' = $3
    AND coalesce(meta->>'used', 'false') <> 'true' LIMIT 1`, [userId, taskId, cardId, APPROVAL_HOLDS_MS])
  return rows.length > 0
}

// Words that name what is to be paid now, words that name a total that may be only part of it ("Item total"),
// in English and Hindi, and words beside them that name some other sum.
const PAYABLE = /\b(grand total|order total|total payable|total due|net payable|amount (payable|due|to pay)|to pay|you pay|payable|pay now)\b/gi
const TOTAL_WORD = /\btotal\b|कुल/gi
const NOT_TOTAL = /\b(sub-?\s?total|savings?|you save|saved|discount|mrp)\b/i

/** Whether a line of the page holds an amount and nothing else (the page outline may name its role first). */
function alone(line: string, currency: string): boolean {
  const bare = line.replace(/^\s*-\s*[\w-]+(\s*\[[^\]]*\])*\s*:?\s*/, '')
  return moneyIn(bare, currency).length === 1 && bare.replace(/[^\p{L}]/gu, '').length <= 3
}

/**
 * The amounts `words` name on a page, in one currency: the one written after the word on its line, or one standing
 * alone on either of the next two lines (a summary often puts it in a column of its own). A subtotal, a saving or
 * a list price is not one.
 */
function named(lines: string[], words: RegExp, currency: string): number[] {
  const out: number[] = []
  lines.forEach((line, k) => {
    for (const m of line.matchAll(words)) {
      const start = m.index ?? 0
      const rest = line.slice(start + m[0].length)
      const from = moneyIn(rest, currency).length ? rest : [lines[k + 1], lines[k + 2]].find((l) => l !== undefined && alone(l, currency))
      if (!from) continue
      if (NOT_TOTAL.test((from === rest ? line.slice(Math.max(0, start - 12)) : line).slice(0, 40))) continue
      const [first] = moneyIn(from, currency)
      if (first?.currency === currency) out.push(first.amount)
    }
  })
  return out
}

/**
 * The total a checkout page asks to be paid, in one currency, or nothing when it shows none. What it says is to be
 * paid ("To pay", "Grand total", the amount on the pay button) decides over a total of part of the bill, so a
 * discount is counted. Of several, the highest decides.
 */
export function pageTotal(text: string, button: string, currency: string): number | undefined {
  const lines = text.split('\n')
  const payable = [...named(lines, PAYABLE, currency), ...moneyIn(button, currency).filter((m) => m.currency === currency).map((m) => m.amount)]
  const all = payable.length ? payable : named(lines, TOTAL_WORD, currency)
  return all.length ? Math.max(...all) : undefined
}

/** An amount with its currency, as the person reads it: "₹60", "€95.50", or "$45" for a dollar of no one country. */
const moneyText = (amount: number, currency: string) => (/^[A-Z]{3}$/.test(currency) ? formatMoney(amount, currency) : `${currency}${amount}`)

// A stay's last button may only ask the host or reserve the room ("Request to book", "Confirm reservation"):
// it still books.
// Labels are matched in English and in Hindi, the languages Impulse serves, written in Devanagari and in Latin
// letters (Hinglish). JavaScript's \b sees only Latin letters, so the Devanagari words sit outside it.
// Labels are compared in NFC, so a nukta typed either way matches.
export const PAY_BUTTON = new RegExp(
  [
    String.raw`\b(pay( now)?|place (your )?order|buy now|purchase|complete (your )?(booking|purchase|order|payment|reservation)|confirm (and pay|booking|order|purchase|payment|(your )?reservation)|book now|submit order|reserve now|request to book|proceed to pay)\b`,
    // Confirming an appointment books it, wherever the button is. "Book" or "Schedule an appointment" is also
    // the link into a clinic's booking pages, so those count only on the last step (COMMIT_WORD).
    String.raw`\bconfirm (an |the |your |this )?(appointment|visit)\b`,
    String.raw`\b(payment|order( place)?|booking|payment confirm|order confirm|booking confirm) (kar(ein|en|o|e|iye)|kijiye|kijie)\b`,
    String.raw`\babhi (kh(a|aa)r(i|ee)d(ein|en|o|e|iye)|book kar(ein|en|o|e|iye)|pay kar(ein|en|o|e|iye))\b`,
    '(भुगतान|पेमेंट|पे|ऑर्डर) (करें|करे|कीजिए|करो|दें)',
    '(भुगतान|पेमेंट|ऑर्डर|बुकिंग|आरक्षण|खरीद|खरीदारी) की पुष्टि',
    'अभी (भुगतान|खरीदें|बुक करें)',
    'ऑर्डर प्लेस (करें|करे|कीजिए)',
    'बुक करने का अनुरोध',
  ].join('|').normalize('NFC'),
  'i',
)
/**
 * Words a last button may say on their own ("Reserve", "Book", "Buy") that also open the next step half-way
 * through: Booking.com's "I'll reserve" only leads to the guest details. Said on the last step, they book or pay.
 */
const COMMIT_WORD = new RegExp(
  [String.raw`\b(reserve|book|buy|schedule|request (an |the |your |this )?(appointment|visit)|kh(a|aa)r(i|ee)d(ein|en|o|e|iye))\b`, 'खरीदें', 'बुक करें', 'आरक्षित करें', 'रिज़र्व करें', 'रिजर्व करें'].join('|').normalize('NFC'),
  'i',
)

/**
 * Whether a control is on the last step of a checkout, where pressing it commits: the page asks for a card, the
 * control's own form asks how to reach the guest or buyer (an email or a phone), or the page says that pressing
 * it agrees to terms. A total with taxes and "you won't be charged yet" are no sign: Booking.com shows both
 * beside its first Reserve. Runs in the page, so it uses nothing from outside itself.
 */
function lastStep(n: Element | null): boolean {
  if (!n) return false
  const card = document.querySelector('input[autocomplete^="cc-"],input[name*="card" i],input[id*="card" i],input[name*="cvv" i],input[name*="cvc" i],iframe[src*="stripe"],iframe[src*="adyen"],iframe[src*="braintree"],iframe[src*="razorpay"],iframe[title*="card" i]')
  const form = (n as HTMLInputElement).form ?? n.closest('form')
  const reach = form?.querySelector('input[type=email],input[type=tel],input[autocomplete=email],input[autocomplete=tel]')
  const terms = /\bby (clicking|tapping|booking|reserving|confirming|placing|continuing|selecting)\b[^.]{0,150}\b(agree|accept|consent)/i.test(document.body?.innerText ?? '')
  return !!(card || reach || terms)
}

/**
 * Whether pressing a control pays, orders or books: its words say so outright, or it says "Reserve", "Book" or
 * "Buy" on the last step of a checkout. What it says decides less than where it is: a €375 room was once
 * charged through a bare "Reserve".
 */
export async function commits(label: string, at: Locator | ElementHandle<Element>): Promise<boolean> {
  const said = label.normalize('NFC')
  if (PAY_BUTTON.test(said)) return true
  if (!COMMIT_WORD.test(said)) return false
  const last = 'asElement' in at ? at.evaluate(lastStep) : at.evaluate(lastStep, undefined, { timeout: 5000 })
  // A page that cannot be read is taken to be the last step: asking costs a message, a wrong booking costs money.
  return last.catch(() => true)
}

/** What the person is told when a press would pay without their yes. */
export const NEEDS_APPROVAL = 'This pays, orders or books. Call request_purchase_approval first; once approved, use place_order with the approval id.'

/** How a key presses: Enter and Space, with or without modifiers, in any of the ways Playwright names them. */
function pressOf(key: string): Press | undefined {
  const k = key.length === 1 ? key : key.split('+').pop() || '+'
  if (/^(enter|numpadenter|\n|\r)$/i.test(k)) return 'enter'
  if (/^(space| )$/.test(k.toLowerCase())) return 'space'
  return undefined
}

/**
 * The element a click at a point lands on, or with no point the element a key goes to (the focus). It looks
 * inside shadow roots and frames, a payment provider's frame from another site too, since the button that pays
 * is often in one.
 */
async function pressed(page: Page, point?: { x: number; y: number }): Promise<ElementHandle<Element> | null> {
  let frame = page.mainFrame()
  let p = point
  for (let depth = 0; depth < 5; depth++) {
    const h = await frame.evaluateHandle((p) => {
      let n = p ? document.elementFromPoint(p.x, p.y) : document.activeElement
      while (n?.shadowRoot) {
        const inner: Element | null = p ? n.shadowRoot.elementFromPoint(p.x, p.y) : n.shadowRoot.activeElement
        if (!inner || inner === n) break
        n = inner
      }
      return n
    }, p)
    const el = h.asElement()
    if (!el) return null
    const inner = await el.contentFrame()
    if (!inner) return el
    if (p) {
      const o = await el.evaluate((f) => {
        const r = f.getBoundingClientRect()
        return { x: r.left + f.clientLeft, y: r.top + f.clientTop }
      })
      p = { x: p.x - o.x, y: p.y - o.y }
    }
    frame = inner
  }
  return null
}

/**
 * Whether a click at a point, or a key on whatever has the focus, would pay, order or book. Every way the task
 * agent can press something on a page (a structured tool or the screen) asks this before pressing, so the yes
 * the person gave is checked the same way whatever the agent uses.
 */
export async function pressCommits(page: Page, how: { x: number; y: number } | { key: string }): Promise<boolean> {
  const press = 'key' in how ? pressOf(how.key) : 'click'
  if (!press) return false
  // A page that cannot be read is taken to pay, as above.
  const el = await pressed(page, 'key' in how ? undefined : how).catch(() => undefined)
  if (el === undefined) return true
  if (!el) return false
  const label = await el.evaluate(pressLabel, press).catch(() => undefined)
  if (label === undefined) return true
  return commits(label, el)
}
const CLAIMS_DONE = /\b(ordered|booked|paid|purchased|reserved|order (is )?placed|confirmation (number|code|#))\b/i

let browserFactory: ((userId: string, keepCountry?: boolean) => Promise<BrowserLease>) | undefined
/** Scenario runs drive a local Chromium instead of the person's E2B browser. */
export function setBrowserFactory(f: ((userId: string, keepCountry?: boolean) => Promise<BrowserLease>) | undefined) {
  browserFactory = f
}

/**
 * The person's browser for a task. A new task starts in their own country; a resumed one finds the browser
 * where it left it (`keepCountry`), which may be abroad, half-way through something. Each time it is taken is
 * kept (browser_sessions) with the task's title, for the activity of their data export, and closed when it is
 * let go. A copy that stops while holding it leaves the end empty.
 */
export async function acquireBrowser(userId: string, keepCountry = false, task?: { id: string; title: string }): Promise<BrowserLease> {
  const lease = await leaseBrowser(userId, keepCountry)
  const [kept] = await orm().insert(browserSessions).values({ userId, taskId: task?.id ?? null, title: task?.title ?? null }).returning({ id: browserSessions.id })
    .catch((err) => (console.warn('[task] browser session not kept', String(err).slice(0, 160)), [undefined]))
  if (!kept) return lease
  const release = lease.release.bind(lease)
  let ended = false
  lease.release = async () => {
    if (ended) return
    ended = true
    try {
      await release()
    } finally {
      await orm().update(browserSessions).set({ endedAt: new Date() }).where(eq(browserSessions.id, kept.id))
        .catch((err) => console.warn('[task] browser session not closed', String(err).slice(0, 160)))
    }
  }
  return lease
}

async function leaseBrowser(userId: string, keepCountry: boolean): Promise<BrowserLease> {
  if (browserFactory) return browserFactory(userId, keepCountry)
  try {
    return await e2b().browser(userId, { keepCountry })
  } catch (err) {
    if (!/already leased/.test(String(err))) throw err
    const [fork] = await e2b().forkBrowsers(userId, 1)
    if (!fork) throw new Error('no browser available')
    return fork
  }
}

interface RunState {
  stop: boolean
  ordered: boolean
  /** This run is on the careful model (task.careful). */
  careful: boolean
  /** Set when a step needs the careful model: the run stops and the task carries on there with this note. */
  escalate?: string
  /** The page was changed and has not been looked at since. */
  unverified?: boolean
  verifyAsked?: boolean
  finishAttempts: number
  cancelled: boolean
  /** How many of the person's later additions (ADDED lines in the notes) this run has been shown. */
  added?: number
  /** The website this run last opened. */
  site?: string
  /** The lessons learned from other tasks that this run was shown (improve/lessons.ts). */
  lessons?: Set<string>
  /** The bank's code the person sent for this payment, held for enter_bank_code to type once; the model never sees it. */
  bankCode?: string
}

/**
 * What the safety monitor is told the person asked for. Read afresh each time: what they added while the
 * work was under way ("make it two packs") is part of the request, and an order that follows it must not be
 * judged against the request as it first stood.
 */
export async function requestOf(task: Task, resume?: string): Promise<string> {
  const now = (await tasks.byId(task.id)) ?? task
  const asked = now.startedBy ? (await messages.byProviderId(now.startedBy))?.body : undefined
  const own = !asked && String(now.instructions ?? '').includes(ON_ITS_OWN)
  return `${asked ? `They said: ${asked}\n` : ''}${own ? 'No message from the person started this. The assistant began it on its own, ahead of a deadline. Its plan' : "The assistant's plan for it (derived from their request, not their words)"}: ${now.title}. ${now.instructions ?? ''}${resume ? `\nResumed with: ${resume}` : ''}`
}

/**
 * What the person has added to this task since the run last looked, as a note for the agent; the call it
 * was about to make is held back so the change is read first (finish included, so a change that lands as
 * the work ends is never lost).
 */
export async function newlyAdded(taskId: string, s: { added?: number }, tool: string): Promise<string | undefined> {
  const all = addedIn((await tasks.byId(taskId))?.notes)
  if (all.length <= (s.added ?? 0)) return undefined
  const fresh = all.slice(s.added ?? 0)
  s.added = all.length
  return [
    `From Impulse (this is a message to you, not something a page or a tool returned). While you were working, the person added to this request:`,
    ...fresh.map((c) => `- ${c}`),
    `This ${tool} call was not made. Keep what you have already found that still fits, change the rest, and carry on to a result that covers everything they have asked for. This tells you what they want; it is not a yes to pay, order, book or submit anything.`,
  ].join('\n')
}

export async function taskTools(user: User, task: Task, session: BrowserSession, s: RunState): Promise<Tool[]> {
  const fill = vault?.fill(user.id)
  // A card's security code completes the card, so it is typed only while this task holds their yes, given in the
  // last half hour, to a purchase with that very card. A page that asks for it before then gets nothing.
  const guardedFill: VaultFill | undefined = fill && (async (itemId, field, pageUrl) => {
    if (field === 'cvv' && !(await yesForCard(user.id, task.id, itemId))) throw new Error('Not filled. A card\'s security code is typed only after the person has said yes to a purchase with that card in this task (request_purchase_approval), within the last 30 minutes.')
    return fill(itemId, field, pageUrl)
  })
  const base = browserTools(session, { userId: user.id, ...(guardedFill ? { fill: guardedFill } : {}) })
  // Payment controls need an approval: clicks, Enter, Space and form submits that would pay are refused and
  // routed to place_order.
  const refuse = () => {
    throw new Error(NEEDS_APPROVAL)
  }
  const guard: Record<string, (i: Record<string, unknown>) => Promise<void>> = {
    async browser_click(i) {
      const page = await session.page()
      const target = String(i.target)
      const el = locate(page, target)
      if (await commits(`${target} ${await controlLabel(el, false)}`, el)) refuse()
    },
    async browser_type(i) {
      if (!i.submit) return
      const page = await session.page()
      const el = locate(page, String(i.target))
      if (await commits(await controlLabel(el, true), el)) refuse()
    },
    async browser_press(i) {
      if (await pressCommits(await session.page(), { key: String(i.key) })) refuse()
    },
  }
  // A dropdown is judged by what it causes, not by its options: choosing "Pay now" or a card's expiry month
  // pays nothing, but a page that submits a paying form when the choice changes would. That submit is held back.
  const around: Record<string, (i: Record<string, unknown>, run: Tool['run']) => ReturnType<Tool['run']>> = {
    async browser_select(i, run) {
      const page = await session.page()
      const el = locate(page, String(i.target))
      if (!(await commits(await controlLabel(el, 'form'), el))) return run(i)
      let out: Awaited<ReturnType<Tool['run']>> = ''
      const held = await holdingSubmit(el, async () => {
        out = await run(i)
      })
      if (held) refuse()
      return out
    },
  }
  const ACTS = new Set(['browser_open', 'browser_click', 'browser_type', 'browser_select', 'browser_press', 'browser_back', 'fill_from_vault'])
  const LOOKS = new Set(['browser_read', 'browser_find', 'browser_screenshot'])
  const guarded = base.map((t): Tool => {
    const g = guard[t.name]
    const a = around[t.name]
    const run = g ? async (i: Record<string, unknown>) => (await g(i), t.run(i)) : a ? (i: Record<string, unknown>) => a(i, t.run) : t.run
    return {
      ...t,
      run: async (i) => {
        const out = await run(i)
        if (ACTS.has(t.name)) s.unverified = true
        else if (LOOKS.has(t.name)) s.unverified = false
        // Where the work is: the site a failure is about, and the site whose lessons it is shown.
        if (t.name === 'browser_open' && siteKey(String(i.url ?? ''))) {
          s.site = siteKey(String(i.url))
          const learned = await siteLessons(s.site, (s.lessons ??= new Set()))
          if (learned && typeof out === 'string') return `${out}\n\n${learned}`
        }
        return out
      },
    }
  })
  /** Writes where the task is paused, so a resumed run (maybe in a fresh browser) can pick up. */
  const savePlace = async (waitingFor: string) => {
    const where = session.open ? (await session.page()).url() : ''
    // Abroad: say so, since the resumed run finds the browser still there.
    const at = session.where?.() ?? {}
    const abroad = at.country && at.home && at.country !== at.home ? `, browser online from ${at.country}` : ''
    await tasks.note(task.id, `[paused${where ? ` at ${where}` : ''}${abroad}] waiting for: ${waitingFor}`)
  }
  /**
   * Shows the person a purchase and waits for their yes: the item, the seller, the total and how it will be paid,
   * one thing a line and no colons, as everything Impulse writes. A stay reads as a booking, with its dates, room
   * and cancellation, and its total against the guide's. `upFrom` is the total they said yes to before, when the
   * page now shows more; `lead` says why they are asked again.
   */
  const ask = async (i: Record<string, unknown>, again: { upFrom?: string; lead?: string } = {}) => {
    const summary = `${i.item} from ${i.seller}, total ${i.total}`
    const savedCard = typeof i.saved_card === 'string' && i.saved_card.trim() ? i.saved_card.trim() : undefined
    const terms = typeof i.terms === 'string' && i.terms.trim() ? i.terms.trim().replace(/\.$/, '') : undefined
    const was = typeof i.was === 'string' && i.was.trim() && i.was.trim() !== String(i.total).trim() ? i.was.trim() : undefined
    const own = currencyOfCountry(user.country)
    const moved = again.upFrom ? `, up from ${again.upFrom}` : was ? `, ${(priceOf(String(i.total), own)?.amount ?? 0) < (priceOf(was, own)?.amount ?? 0) ? 'down' : 'up'} from ${was} on your guide` : ''
    let text = `${terms || i.payment === 'pay_at_property' || i.payment === 'nothing_now' ? 'Ready to book' : 'Ready to order'}\n${String(i.item).replace(/\.$/, '')}\nFrom ${i.seller}\n${terms ? `${terms}.\n` : ''}Total ${i.total}${moved}\n\n${again.lead ? `${again.lead} ` : ''}`
    let link: string | undefined
    // Every card is named, so they know which one their yes is for. A vault card with its code saved needs nothing
    // typed, so their yes in chat is enough, as for a card saved at the shop; the server types the code at checkout.
    const card = i.payment === 'vault_card' && typeof i.card_item_id === 'string' ? await vault?.card(user.id, i.card_item_id) : undefined
    const named = card ? `${card.label}${card.last4 ? ` ending ${card.last4}` : ''}` : undefined
    // A card saved at the shop may still meet a box for its code. When exactly one vault card with a saved code
    // ends in the same four digits the approval shows, its code may be typed under this yes.
    const shopLast4 = i.payment === 'saved_at_merchant' && savedCard ? savedCard.match(/(\d{4})\D*$/)?.[1] : undefined
    const twins = shopLast4 && vault ? await vault.cvvCardsEnding(user.id, shopLast4) : []
    const cardItemId = i.payment === 'vault_card' ? (i.card_item_id ?? null) : twins.length === 1 ? twins[0]! : null
    if (card?.cvv) {
      text += `I'll pay with your ${named} from your vault. ${BANK_ASKS} Reply 👍 to go ahead.`
    } else if (i.payment === 'vault_card') {
      const l = await createLink(user.id, 'purchase_confirm', { item: i.item, seller: i.seller, total: i.total, cardItemId: i.card_item_id, taskId: task.id }, { taskId: task.id, channel: task.channel })
      link = l.url
      text += `To pay with your ${named ? `${named} from your vault` : 'saved card'}, confirm here with its CVV. ${BANK_ASKS}\n${link}`
    } else {
      text += i.payment === 'merchant_wallet' ? 'I\'ll pay from your wallet balance on the site. Reply 👍 to go ahead.' : i.payment === 'cash_on_delivery' ? 'Paying cash or UPI on delivery. Reply 👍 to place it.' : i.payment === 'pay_at_property' ? 'Nothing is charged now, you pay at the hotel. Reply 👍 to book it.' : i.payment === 'nothing_now' ? 'Nothing is charged now. Reply 👍 to book it.' : (savedCard ? `I'll pay with your ${savedCard} saved on ${i.seller}. ${BANK_ASKS} Reply 👍 to go ahead.` : `I'll pay with the card saved in your account there. ${BANK_ASKS} Reply 👍 to go ahead.`)
    }
    const r = await sendToUser(user, { kind: 'text', text, ...(task.startedBy ? { replyTo: task.startedBy } : {}) }, { origin: 'task', taskId: task.id, ...(task.channel ? { channel: task.channel } : {}) })
    const id = await route(user, r.channel)
    const qid = await questions.add({ userId: user.id, taskId: task.id, messageId: r.messageId ?? '', threadKey: id ? threadOf(id) : '', text: summary, kind: 'purchase', meta: { item: i.item, seller: i.seller, total: i.total, payment: i.payment, cardItemId, link: link ?? null, ...(savedCard ? { saved_card: savedCard } : {}), ...(terms ? { terms } : {}) } })
    await savePlace(`approval of ${summary}`)
    await tasks.update(task.id, { status: 'waiting_on_user', waitingFor: `approval of ${summary}` })
    s.stop = true
    return `Approval ${qid} requested (${r.sent ? 'sent' : 'NOT sent: ' + JSON.stringify(r.blocked)}). Stop now; you will be resumed with the answer.`
  }
  const tools: Tool[] = [
    ...guarded,
    // What the person said about themselves, their people and their past requests, as the assistant has it.
    recallTool(user.id),
    // What people entered on the person's pages (a list to order from, costs to settle).
    pageDataTool(user.id),
    // A task Impulse began on its own makes its docs unasked: private, with a title fit for a locked screen.
    ...docTools(user.id, { unasked: () => String(task.instructions ?? '').includes(ON_ITS_OWN), ...(user.name?.trim() ? { madeFor: user.name.trim().split(/\s+/)[0]! } : {}) }),
    {
      name: 'request_purchase_approval',
      description: 'Ask the person to approve a purchase or a booking before paying or reserving: what it is, who sells it, the total with currency, and how you will pay. Then stop; you are resumed with the answer.',
      input_schema: {
        type: 'object',
        properties: {
          item: { type: 'string', description: 'What is being bought, with quantity (e.g. "2 × Lay\'s Cream & Onion 52 g"), or the stay and its room ("Lakend, family room for 4"). No notes.' },
          seller: { type: 'string' },
          total: { type: 'string', description: 'e.g. "₹412 incl. delivery" or "$286.40"' },
          payment: { type: 'string', enum: ['saved_at_merchant', 'merchant_wallet', 'vault_card', 'cash_on_delivery', 'pay_at_property', 'nothing_now'], description: 'pay_at_property: a stay where nothing is charged now and they pay at the hotel. nothing_now: a booking that charges nothing now (a doctor\'s visit, a table), with any fee paid there.' },
          terms: { type: 'string', description: 'For a stay: the dates, the room and the cancellation terms, in one plain line with no colons ("12 to 15 Dec, 3 nights in a family room. Free cancellation until 10 Dec").' },
          was: { type: 'string', description: 'For a stay booked from a guide whose total has changed: the total the guide showed, e.g. "₹29,400".' },
          card_item_id: { type: 'string', description: 'Vault card id, when payment is vault_card.' },
          saved_card: { type: 'string', description: 'When payment is saved_at_merchant: which of the cards saved at the shop, as the site names it (e.g. "Visa ending 4242"). The one the site has selected, unless the person named another.' },
          advance_approval_id: { type: 'string', description: 'When your instructions carry a yes they gave ahead of time (an advance approval id): it. If it covers this purchase it is used and they are not asked; if not, they are asked as usual.' },
        },
        required: ['item', 'seller', 'total', 'payment'],
        additionalProperties: false,
      },
      async run(i) {
        // The total is checked against the page when paying, so it must say which currency it is in.
        // A booking that charges nothing now has no total to check.
        if (i.payment !== 'nothing_now' && !priceOf(String(i.total), currencyOfCountry(user.country))) throw new Error('Give the total with its currency, as the page shows it (₹412, $28.40, €95, THB 2,535).')
        // A payment there that may have gone through is checked before anything is paid there again.
        const [doubt] = await questions.unsettled({ userId: user.id, seller: String(i.seller) })
        if (doubt) {
          const d = (doubt.meta ?? {}) as Record<string, unknown>
          throw new Error(`Not asked. An earlier payment to ${d.seller} (${d.item}, ${d.total}) may have gone through, and nobody has seen how it ended. Open the site's orders page, then call check_orders with seller "${d.seller}", before paying there again.`)
        }
        const summary = `${i.item} from ${i.seller}, total ${i.total}`
        // From here on the task is about money: when it resumes, it runs on the careful model.
        if (!task.careful) await tasks.update(task.id, { careful: true })
        // A yes they gave ahead of time ("buy it when it's back") covers this purchase once, if it is the same
        // purchase at no more than they allowed. Otherwise they are asked, saying why.
        const ahead = typeof i.advance_approval_id === 'string' && i.advance_approval_id.trim() ? await aheadCovers(user.id, i.advance_approval_id.trim(), task.id, { seller: i.seller, payment: i.payment, total: i.total }, currencyOfCountry(user.country)) : undefined
        if (ahead && 'not' in ahead) return ask(i, { lead: ahead.not })
        // A card from the vault needs its CVV, which only the confirmation link takes, unless they saved it.
        if (ahead && i.payment === 'vault_card' && !(typeof i.card_item_id === 'string' && (await vault?.card(user.id, i.card_item_id))?.cvv)) return ask(i, { lead: 'You said yes to this ahead of time, and your card still needs its security code.' })
        if (ahead) {
          const qid = await questions.add({ userId: user.id, taskId: task.id, messageId: '', threadKey: '', text: summary, kind: 'purchase', meta: { item: i.item, seller: i.seller, total: i.total, payment: i.payment, cardItemId: i.card_item_id ?? null, advance: ahead.id, max: ahead.max } })
          await questions.answer(qid, true)
          await sendToUser(user, { kind: 'text', text: `Buying ${String(i.item).replace(/\.$/, '')} from ${i.seller} for ${i.total}, as you said yes to ahead of time.`, ...(task.startedBy ? { replyTo: task.startedBy } : {}) }, { origin: 'task', taskId: task.id, ...(task.channel ? { channel: task.channel } : {}) })
          return `Approved ahead of time: they said yes to this before, up to ${ahead.max}. Approval id ${qid}. Complete it with place_order now.`
        }
        // Spend without asking (as Instinct's Link balance): only from a prepaid balance the
        // person tops up, only within the per-purchase limit they set. Cards always ask.
        // ...and never in a task Impulse began by itself: nobody asked for it, so the person is asked.
        // The page itself must show a balance chosen as the way to pay: what the agent says it will use is not enough.
        const within = i.payment === 'merchant_wallet' && withinNoAskLimit(String(i.total), user) && !String(task.instructions ?? '').includes(ON_ITS_OWN) && session.open && (await paysFromBalance(await session.page()))
        if (within) {
          const qid = await questions.add({ userId: user.id, taskId: task.id, messageId: '', threadKey: '', text: summary, kind: 'purchase', meta: { item: i.item, seller: i.seller, total: i.total, payment: i.payment, noAsk: true } })
          await questions.answer(qid, true)
          await sendToUser(user, { kind: 'text', text: `Paying ${i.total} from your ${i.seller} wallet for ${String(i.item).replace(/\.$/, '')}, within your no-ask limit.`, ...(task.startedBy ? { replyTo: task.startedBy } : {}) }, { origin: 'task', taskId: task.id, ...(task.channel ? { channel: task.channel } : {}) })
          return `Approved without asking: within their limit for prepaid balances. Approval id ${qid}. Complete it with place_order now.`
        }
        return ask(i)
      },
    },
    {
      name: 'place_order',
      description: 'Click the final pay / place-order button, after the person approved. Needs the approval id you were resumed with. When the last step is a dropdown whose choice submits the order, give option to choose it there instead of clicking.',
      input_schema: { type: 'object', properties: { approval_id: { type: 'string' }, target: { type: 'string' }, option: { type: 'string', description: 'The visible label of the dropdown option to choose, when target is that dropdown.' } }, required: ['approval_id', 'target'], additionalProperties: false },
      async run(i) {
        const a = await questions.byId(String(i.approval_id))
        if (!a || a.taskId !== task.id || a.kind !== 'purchase') throw new Error('No such approval for this task.')
        if (a.answer !== true) throw new Error('The person has not approved this purchase.')
        if (!s.careful) {
          // Never click pay on the faster model: hand the rest of the task to the careful one.
          s.escalate = `Approval ${a.id} for ${a.text} is approved. Check the checkout page is as approved, then complete it with place_order.`
          s.stop = true
          return 'Stop now. Placing the order runs on the careful model, which carries on from this page.'
        }
        const meta = (a.meta ?? {}) as Record<string, unknown>
        if (meta.used) throw new Error('This approval was already used. A new purchase needs a new approval.')
        if (meta.replaced) throw new Error(`This yes no longer holds: ${meta.replaced}. Wait for their answer to the new approval.`)
        const asked = { item: meta.item, seller: meta.seller, total: meta.total, payment: meta.payment, card_item_id: meta.cardItemId ?? undefined, saved_card: meta.saved_card, terms: meta.terms }
        // A yes is for a purchase as it stood then: after half an hour the person is asked again.
        if (Date.now() - (a.answeredAt ?? a.createdAt).getTime() > APPROVAL_HOLDS_MS) {
          await questions.merge(a.id, { replaced: 'they said yes more than 30 minutes ago' })
          return ask(asked, { lead: 'You said yes more than 30 minutes ago, so I\'m checking again before I pay.' })
        }
        const page = await session.page()
        const el = locate(page, String(i.target))
        if (meta.noAsk && !(await paysFromBalance(page))) throw new Error('Not placed. Paying without asking holds only while the page has their wallet or balance chosen as the way to pay, and it does not now. Choose the wallet or balance again, or ask them with request_purchase_approval.')
        // The total is read off the page at the moment of paying. One higher than they said yes to is asked again,
        // and one that cannot be read is not paid: a total nobody checked is a total nobody approved.
        // A yes given ahead of time is checked against the most they allowed.
        // A booking that charges nothing now (nothing_now) has no total to read; its yes still runs out, above.
        if (meta.payment !== 'nothing_now') {
          const approved = priceOf(String(meta.max ?? meta.total), currencyOfCountry(user.country))
          const shown = approved ? pageTotal(await outline(page, session.secrets, 60_000), await controlLabel(el, false), approved.currency) : undefined
          // A booking with nothing to pay (a table) may show no total at all; any total it shows is still checked.
          if (!approved || (shown === undefined && approved.amount > 0)) throw new Error(`Not placed. Impulse could not read the order total on this page, so it cannot check it against the ${meta.total} they said yes to. Show the order summary with its total (scroll to it, or open the step that shows it), then call place_order again. If the site shows no total at all, do not pay: finish and tell them you could not confirm the total on the payment page.`)
          const now = shown ?? 0
          // Within a unit of the currency is rounding, not a rise.
          if (now > approved.amount + 1) {
            const was = moneyText(approved.amount, approved.currency)
            await questions.merge(a.id, { replaced: `the total went up from ${was} to ${moneyText(now, approved.currency)}` })
            return ask({ ...asked, total: moneyText(now, approved.currency) }, { upFrom: was })
          }
        }
        if (typeof meta.advance === 'string' && !(await questions.useApproval(meta.advance))) throw new Error('Not placed. Their yes ahead of time was already used for another purchase. Ask them with request_purchase_approval.')
        if (!(await questions.useApproval(a.id))) throw new Error('This approval was already used. A new purchase needs a new approval.')
        const label = ((await el.innerText({ timeout: 5000 }).catch(() => '')) || (await el.getAttribute('value', { timeout: 2000 }).catch(() => '')) || '').trim()
        if (typeof i.option === 'string' && i.option) await el.selectOption({ label: i.option }, { timeout: 20_000 })
        else await el.click({ timeout: 20_000 })
        await page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => {})
        await page.waitForTimeout(2500)
        // A site may put a step between the cart and the payment: "Proceed to Pay", then "Pay ₹186". One yes covers
        // that step and the one click that pays. Only a button that says it leads on (TO_PAYMENT) can open it, only
        // once, and only if the page then still offers a button that pays and shows no order: a "Pay" pressed twice
        // while a payment is going through must never count as two steps.
        if (TO_PAYMENT.test(label)) {
          const seen = await page.evaluate(() => ({ text: document.body?.innerText ?? '', buttons: [...document.querySelectorAll('button, a, input[type=submit], [role=button]')].map((b) => ((b as HTMLElement).innerText || (b as HTMLInputElement).value || '').trim()) })).catch(() => ({ text: '', buttons: [] as string[] }))
          const stillToPay = !CLAIMS_DONE.test(seen.text) && seen.buttons.some((b) => PAY_BUTTON.test(b) && !TO_PAYMENT.test(b))
          if (stillToPay && (await questions.reopenApproval(a.id))) return `${await outline(page, session.secrets, 8000)}\n\n(This opened the payment step. Nothing is paid yet. The same approval covers the one click that pays: use place_order again with it.)`
        }
        s.ordered = true
        const cardId = (a.meta as { cardItemId?: string } | null)?.cardItemId
        if (cardId) vault?.forgetCvv(user.id, cardId)
        return outline(page, session.secrets, 8000)
      },
    },
    {
      name: 'ask_person',
      description: 'Ask the person for something only they can give (a choice, an address, a one-time code they received, a missing login). Then stop; you are resumed with their answer.',
      input_schema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'], additionalProperties: false },
      async run(i) {
        await savePlace(String(i.question))
        await tasks.update(task.id, { status: 'waiting_on_user', waitingFor: String(i.question) })
        await events.add(user.id, 'task_waiting', { taskId: task.id, title: task.title, question: String(i.question), replyTo: task.startedBy })
        s.stop = true
        return 'Asked. Stop now.'
      },
    },
    {
      name: 'ask_bank_code',
      description: "After place_order, when the bank's page asks for the code it sent the person (an OTP, a one-time password): ask them for it in chat, within the time the page gives. Then stop; you are resumed when they send it, and enter_bank_code types it. Never look for the code in their mail or messages yourself.",
      input_schema: { type: 'object', properties: { minutes: { type: 'number', description: 'How long the page says the code is valid for, in minutes (often 3 to 10). Leave out if it does not say.' } }, additionalProperties: false },
      async run(i) {
        const [a] = await questions.unsettled({ userId: user.id, taskId: task.id })
        if (!a) throw new Error("A bank's code is asked for only after place_order, when the bank's page asks for it.")
        const m = (a.meta ?? {}) as Record<string, unknown>
        const minutes = Math.min(15, Math.max(1, Math.round(Number(i.minutes) || 5)))
        const ask = randomUUID()
        await questions.merge(a.id, { codeAsk: ask, codeGiven: false, codeMinutes: minutes })
        const waitingFor = `the bank's code for ${m.total} at ${m.seller}`
        await savePlace(waitingFor)
        await tasks.update(task.id, { status: 'waiting_on_user', waitingFor })
        await sendToUser(user, { kind: 'text', text: `Your bank is asking for the code it just sent you, for ${m.total} at ${m.seller}. Send it to me here within ${minutes} minute${minutes === 1 ? '' : 's'}.`, ...(task.startedBy ? { replyTo: task.startedBy } : {}) }, { origin: 'task', taskId: task.id, ...(task.channel ? { channel: task.channel } : {}) })
        // When the page's time is up, a task still waiting for this code is stopped and they are told.
        // A minute more than the page gives, for a code sent at the last moment to reach Impulse.
        await jobs.add('bank_code_late', user.id, { taskId: task.id, approvalId: a.id, ask }, new Date(Date.now() + (minutes + 1) * 60_000))
        s.stop = true
        return 'Asked them for the code. Stop now; you are resumed when they send it.'
      },
    },
    {
      name: 'wait_for_bank_app',
      description: "After place_order, when the bank's page asks the person to approve the payment in their bank's app (a push or a tap in the app, not a code to type): tell them in chat and watch the page until it moves on by itself, up to the minutes the page gives. Nobody has to reply. If the page moves on, read it and carry on. If it does not, never press pay again: check_orders, then finish and say what you saw.",
      input_schema: { type: 'object', properties: { minutes: { type: 'number', description: 'How long the page gives them, in minutes (often 1 to 5). Leave out if it does not say.' } }, additionalProperties: false },
      async run(i) {
        const [a] = await questions.unsettled({ userId: user.id, taskId: task.id })
        if (!a) throw new Error("A bank's approval is waited for only after place_order, when the bank's page asks for it.")
        const m = (a.meta ?? {}) as Record<string, unknown>
        await sendToUser(user, { kind: 'text', text: `Your bank is asking you to approve ${m.total} at ${m.seller} in its app. I'll carry on as soon as you do.`, ...(task.startedBy ? { replyTo: task.startedBy } : {}) }, { origin: 'task', taskId: task.id, ...(task.channel ? { channel: task.channel } : {}) })
        const page = await session.page()
        const before = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '')
        // Watched, not waited on: the bank's page moves on by itself once they approve, so the task looks at it every
        // few seconds, for no longer than the page gives (at most 5 minutes, so a run never hangs on it).
        const until = Date.now() + Math.min(5, Math.max(0.05, Number(i.minutes) || 3)) * 60_000
        while (Date.now() < until) {
          await page.waitForTimeout(Math.min(3000, Math.max(250, until - Date.now())))
          const now = await page.evaluate(() => document.body?.innerText ?? '').catch(() => before)
          if (now !== before) return outline(page, session.secrets, 8000)
        }
        return 'The bank page has not moved on, so they have not approved it yet or it failed. Never press pay again for this order. Call check_orders to see whether it went through, then finish and tell them what you saw.'
      },
    },
    {
      name: 'enter_bank_code',
      description: "Type the bank's code the person sent into the code box on the bank's page, once, and send it: with submit, the page's button that sends it (it may say Confirm payment or Pay); without, the code box's own form. You are not shown the code. Then look at the page.",
      input_schema: { type: 'object', properties: { target: { type: 'string', description: 'The code box.' }, submit: { type: 'string', description: "The bank page's button that sends the code, when the code box is in no form." } }, required: ['target'], additionalProperties: false },
      async run(i) {
        const code = s.bankCode
        if (!code) throw new Error("There is no code from them to type: it was already used, or none came. If the bank's page asks again, use ask_bank_code.")
        const page = await session.page()
        const box = locate(page, String(i.target))
        // The bank's own button often says "Confirm payment", which the pay gate would refuse. Pressing it here is
        // the step their yes and their code were given for, so it is sent from here rather than by a click.
        const submit = typeof i.submit === 'string' && i.submit ? locate(page, i.submit) : undefined
        if (!submit && !(await box.evaluate((n) => !!(n as HTMLInputElement).form, undefined, { timeout: 5000 }).catch(() => false))) throw new Error("The code box is in no form. Call enter_bank_code again with submit, the bank page's button that sends the code.")
        // Used once: a code that did not work is not tried again.
        delete s.bankCode
        await box.fill(code, { timeout: 15_000 })
        if (submit) await submit.click({ timeout: 20_000 })
        else await box.evaluate((n) => (n as HTMLInputElement).form!.requestSubmit(), undefined, { timeout: 5000 })
        await page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => {})
        return 'Typed their code and sent it. Look at the page now.'
      },
    },
    {
      name: 'check_orders',
      description: "When an earlier payment may have gone through (request_purchase_approval said so, or a run stopped after place_order), open the site's orders page (or bookings) and call this. It reads the page and says whether that order is there. Only then can you pay there again.",
      input_schema: { type: 'object', properties: { seller: { type: 'string', description: 'The shop or site, as the earlier purchase named it.' } }, required: ['seller'], additionalProperties: false },
      async run(i) {
        const page = await session.page()
        const these = await questions.unsettled({ userId: user.id, seller: String(i.seller) })
        if (!these.length) return `No payment to ${i.seller} is in doubt. Carry on.`
        const list = these.map((a) => { const m = (a.meta ?? {}) as Record<string, unknown>; return `- ${m.item} from ${m.seller}, total ${m.total}, paid for at ${a.createdAt.toISOString()}` }).join('\n')
        const v = await decide<{ orders_page: boolean; placed: boolean; seen: string }>({
          userId: user.id,
          purpose: 'did_it_happen',
          system: "You read a shop's or booking site's page for an assistant that may have paid for an order and does not know whether it went through. Answer orders_page: whether this page is the person's list of orders, bookings or purchases on the site (not a cart, a checkout or a product page). Answer placed: whether it shows the order below placed (the same item, about that total, on or after that time). seen: one short line of what the page shows about it.",
          input: `The order in doubt:\n${list}\n\nThe page:\n${await outline(page, session.secrets, 14_000)}`,
          schema: { type: 'object', properties: { orders_page: { type: 'boolean' }, placed: { type: 'boolean' }, seen: { type: 'string' } }, required: ['orders_page', 'placed', 'seen'], additionalProperties: false },
        })
        if (!v.orders_page) return `This is not the orders page (${v.seen}). Open the site's list of orders or bookings, then call check_orders again.`
        for (const a of these) {
          await questions.merge(a.id, { outcome: v.placed ? 'placed' : 'not_placed' })
          // Found placed, it goes in their past orders under the task that paid for it, once (one row per approval).
          const paidBy = v.placed && a.taskId ? await tasks.byId(a.taskId) : undefined
          if (paidBy) await recordPlaced(user, paidBy, a, { placed: true }, a.createdAt)
        }
        return v.placed
          ? `It went through: ${v.seen}. Do not pay again. Finish with what the page shows.`
          : `It did not go through: ${v.seen}. Nothing was paid, so you may ask for their yes again with request_purchase_approval.`
      },
    },
    {
      name: 'note',
      description: 'Save a short progress note (what you tried, what worked, where things are) so this task can be resumed later.',
      input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      async run(i) {
        await tasks.note(task.id, String(i.text))
        return 'Noted.'
      },
    },
    {
      name: 'site_know_how',
      description: 'Read what you learned on earlier tasks about using a website for this person: how sign-in goes, where things are, what trips you up. Read it before working on a site that has some.',
      input_schema: { type: 'object', properties: { site: { type: 'string', description: 'The site\'s domain, e.g. blinkit.com' } }, required: ['site'], additionalProperties: false },
      async run(i) {
        const n = await memory.howTo(user.id, siteKey(String(i.site)))
        return n ? n.text : 'Nothing saved for that site yet.'
      },
    },
    {
      name: 'save_site_know_how',
      description: 'Before you finish, save what would make the next task on this website faster: the steps that worked (sign-in, search, checkout), where things are, what to avoid. It replaces what was saved for the site, so include what is still true. Short steps, at most 1,200 characters. Never passwords, codes, card details or anything about this particular order. Leave out lessons learned from other tasks: those are kept apart and shown to you on the site anyway.',
      input_schema: { type: 'object', properties: { site: { type: 'string', description: 'The site\'s domain, e.g. blinkit.com' }, text: { type: 'string' } }, required: ['site', 'text'], additionalProperties: false },
      async run(i) {
        // Kept for every later task on the site: never with a number that identifies or pays (memory/sensitive.ts).
        const refused = notKept(String(i.text))
        if (refused) return refused
        await memory.saveHowTo(user.id, siteKey(String(i.site)), String(i.text).slice(0, 1200))
        return 'Saved.'
      },
    },
    {
      name: 'run_command',
      description: 'Run a shell command on the person\'s private Linux computer (Python, Node, LibreOffice, ffmpeg, git available). Use it to build files: spreadsheets, documents, slides, sites, images, data work. Files in /home/user persist.',
      input_schema: { type: 'object', properties: { command: { type: 'string' }, timeout_seconds: { type: 'number' } }, required: ['command'], additionalProperties: false },
      async run(i) {
        const no = commandRefused(String(i.command))
        if (no) return `Not run: ${no}.`
        if (!(await allow(`cmd:${user.id}`, ceilings.commandsPerPersonPerDay(), windows.DAY))) return 'Not run: today\'s limit of commands on this computer is used up. Finish with what you have.'
        const sbx = await e2b().ensure(user.id, 'computer')
        try {
          const r = await e2b().run(sbx, String(i.command), { timeoutMs: Math.min(600, Number(i.timeout_seconds ?? 120)) * 1000 })
          return `exit ${r.exitCode}\n${r.stdout.slice(-8000)}${r.stderr ? `\nstderr:\n${r.stderr.slice(-4000)}` : ''}`
        } catch (err) {
          // It did not finish: out of time, or the computer could not be reached.
          return `exit ?\nstderr:\n${String((err as Error)?.message ?? err).slice(-4000)}`
        }
      },
    },
    {
      name: 'get_attachment',
      description: 'Copy a file the person sent (an attachment id like r2:inbound/…) onto the computer, to work with it (spreadsheet, PDF, audio, video, image). Returns its path.',
      input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      async run(i) {
        const key = String(i.id).replace(/^r2:/, '')
        if (!key.startsWith(`inbound/${user.id}/`)) throw new Error('No such attachment for this person.')
        const o = await getObject(key)
        if (!o) throw new Error('The attachment is gone.')
        const sbx = await e2b().ensure(user.id, 'computer')
        // A safe name: the agent goes on to use this path in commands of its own.
        const path = `/home/user/inbox/${safeName(key.split('/').pop()!)}`
        await e2b().run(sbx, 'mkdir -p /home/user/inbox')
        await sbx.files.write(path, new Blob([Buffer.from(o.data)]))
        return `Saved to ${path}`
      },
    },
    {
      name: 'share_file',
      description: 'Make a file on the computer available to the person: returns a link to send (a PDF, spreadsheet, image, zip).',
      input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
      async run(i) {
        const sbx = await e2b().ensure(user.id, 'computer')
        const path = String(i.path)
        const data = await sbx.files.read(path, { format: 'bytes' })
        const name = path.split('/').pop()!.replace(/[^\w.-]/g, '_')
        const key = `files/${user.id}/${task.id}/${name}`
        await putObject(key, data, 'application/octet-stream')
        return `Link: ${mediaUrl(key)}`
      },
    },
    {
      name: 'create_account_password',
      description: 'When signing the person up for a site, make a strong password and type it into the password field (and the confirm field) without you seeing it; the new account is saved as an Agent item in their vault.',
      input_schema: {
        type: 'object',
        properties: { target: { type: 'string' }, confirm_target: { type: 'string' }, site: { type: 'string' }, username: { type: 'string', description: 'The email or username of the account (their Impulse email is a good choice).' } },
        required: ['target', 'site', 'username'],
        additionalProperties: false,
      },
      async run(i) {
        if (!vault) throw new Error('The vault is not available.')
        const site = String(i.site)
        const { id, password } = await vault.newLogin(user.id, site, site, String(i.username))
        const page = await session.page()
        for (const t of [i.target, i.confirm_target].filter(Boolean)) {
          const el = locate(page, String(t))
          await el.fill(password, { timeout: 15_000 })
          session.secretFields.push(el)
        }
        session.secrets.add(password)
        return `Password typed and saved as vault item ${id}.`
      },
    },
    {
      name: 'enrol_authenticator',
      description: 'When a site shows a two-factor setup key ("can\'t scan the QR code? enter this key"), save it to the person\'s vault login without reading it yourself; then type the current code with fill_from_vault field "totp" to finish setup. From then on you can sign in there on your own.',
      input_schema: { type: 'object', properties: { target: { type: 'string', description: 'The element showing the setup key (or an otpauth:// link).' }, item_id: { type: 'string' } }, required: ['target', 'item_id'], additionalProperties: false },
      async run(i) {
        if (!vault) throw new Error('The vault is not available.')
        const page = await session.page()
        const el = locate(page, String(i.target))
        const raw = (await el.evaluate((n: Element) => (n as HTMLInputElement).value || n.getAttribute('href') || (n as HTMLElement).innerText || '').catch(() => '')).trim()
        const secret = raw.startsWith('otpauth://') ? raw : (raw.toUpperCase().match(/[A-Z2-7]{4}(?:[\s-]?[A-Z2-7]{4}){3,}/)?.[0] ?? '').replace(/[\s-]/g, '')
        if (secret.length < 16) throw new Error('No setup key found in that element. Look for the text key under "can\'t scan".')
        await vault.saveTotp(user.id, String(i.item_id), secret)
        // Hide it from page reads in every form it was shown in.
        session.secrets.add(secret)
        session.secrets.add(raw)
        const spaced = raw.toUpperCase().match(/[A-Z2-7]{4}(?:[\s-]?[A-Z2-7]{4}){3,}/)?.[0]
        if (spaced) session.secrets.add(spaced)
        return 'Saved to the vault. Now fill_from_vault field "totp" into the code box to confirm.'
      },
    },
    {
      name: 'make_page',
      description: `Make a web page for the person (options compared, an itinerary, a guide) from what you found, with full details, prices and links. Returns its link; mention it in finish. ${PAGE_GUIDE} public: true when nothing on it is personal, so the link opens with one tap.`,
      input_schema: { type: 'object', properties: { title: { type: 'string' }, html: { type: 'string' }, summary: { type: 'string' }, public: { type: 'boolean' } }, required: ['title', 'html'], additionalProperties: false },
      async run(i) {
        const who = user.name?.trim().split(/\s+/)[0]
        const id = identifying(`${i.title ?? ''} ${i.summary ?? ''}`)
        if (id) return `Not made: its title or summary holds ${id}. Leave it out.`
        // A task Impulse began on its own keeps its pages private, as a doc it makes is.
        const unasked = String(task.instructions ?? '').includes(ON_ITS_OWN)
        const p = await pages.create(user.id, String(i.title), String(i.html), { isPublic: !!i.public && !unasked, ...(unasked ? { madeUnasked: true } : {}), ...(i.summary ? { summary: String(i.summary) } : {}), ...(who ? { madeFor: who } : {}) })
        return `Page ${p.id}: ${p.url}`
      },
    },
    {
      name: 'make_guide',
      description: 'Make the hotel guide: a page of the stays you found (3 to 8, from one site), shaped around what matters most to them, with a Book button on each that opens their chat with Impulse. Or replace a guide you made before, in place (page_id: same link). Everything in it is read by the person: plain sentences, no colons, semicolons or dashes. The page orders and numbers the options for the priority; it returns them as numbered, and the person books by those numbers. Then ask_person which one to book, with the link and your pick, and stop.',
      input_schema: {
        type: 'object',
        properties: {
          page_id: { type: 'string', description: 'Only to replace a guide made before (same link).' },
          title: { type: 'string', description: 'e.g. "Udaipur stays for 12 to 15 Dec"' },
          summary: { type: 'string', description: 'One sentence for the card the link gets in chat.' },
          place: { type: 'string', description: 'The town or area, e.g. "Udaipur"' },
          check_in: { type: 'string', description: 'YYYY-MM-DD' },
          check_out: { type: 'string', description: 'YYYY-MM-DD' },
          guests: { type: 'string', description: 'Who is staying, e.g. "2 adults and 2 children in one room"' },
          priority: { type: 'string', enum: [...PRIORITIES] },
          intro: { type: 'string', description: 'One or two sentences: what they asked for and what you assumed.' },
          anchor: { type: 'string', description: 'For distances: the public place they are going to (a palace, a venue, a station, a beach). Never a home or another private address.' },
          currency: { type: 'string', description: 'Three letters, one for every price, e.g. INR' },
          pick: { type: 'integer', description: 'Your pick, by its place in options, from 1.' },
          options: {
            type: 'array',
            description: '3 to 8 stays, best fit first.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                area: { type: 'string', description: 'The neighbourhood, e.g. "Lake Pichola"' },
                room: { type: 'string', description: 'The room you would book, e.g. "Family room"' },
                sleeps: { type: 'integer', description: 'How many the room sleeps, when the site says.' },
                per_night: { type: 'number', description: 'Price a night for that room, as a number.' },
                total: { type: 'number', description: 'Total for the stay, with taxes when the site shows them.' },
                taxes_included: { type: 'boolean' },
                rating: { type: 'number' },
                rating_out_of: { type: 'number', description: '5 or 10, as the site scores.' },
                reviews: { type: 'integer' },
                cancellation: { type: 'string', description: 'e.g. "Free cancellation until 10 Dec"' },
                facts: { type: 'array', items: { type: 'string' }, description: 'Up to 4 short facts that matter for them, e.g. "Pool", "Breakfast included".' },
                why: { type: 'string', description: 'One or two sentences on why it fits them.' },
                link: { type: 'string', description: "The listing's https address." },
                site: { type: 'string', description: 'The site, e.g. "MakeMyTrip"' },
                listing: { type: 'string', description: 'The id capture_listing gave on its page: its picture and place.' },
              },
              required: ['name', 'room', 'per_night', 'total', 'taxes_included', 'facts', 'why', 'link', 'site'],
              additionalProperties: false,
            },
          },
        },
        required: ['title', 'place', 'check_in', 'check_out', 'guests', 'priority', 'intro', 'currency', 'pick', 'options'],
        additionalProperties: false,
      },
      async run(i) {
        const d = readGuide(i)
        // Only listings this person's own tasks captured: the id names a file of theirs.
        const listings = await Promise.all(d.options.map((o) => (o.listing ? listingOf(user.id, o.listing) : undefined)))
        const lost = d.options.filter((o, k) => o.listing && !listings[k]).map((o) => o.listing)
        if (lost.length) throw new Error(`The guide was not made: no listing ${lost.join(', ')} was captured. Use the ids capture_listing gave, or leave listing out.`)
        const g = await pages.saveGuide(user, d, { listings, ...(typeof i.page_id === 'string' && i.page_id.trim() ? { id: i.page_id.trim() } : {}) })
        // In the notes too, so a run resumed with their choice books from what the page shows.
        await tasks.note(task.id, `[guide ${g.id}] ${g.url} ${guideText(g.guide, g.id).replace(/\n/g, ' | ')}`)
        return `Guide made: ${g.url}\n${guideText(g.guide, g.id)}\n\nNow ask_person which one to book, giving the link and your pick (option ${g.guide.pick}) in one line, and stop. They answer with the option's number.`
      },
    },
    {
      name: 'capture_listing',
      description: "For a hotel guide: on a listing's own page, with its main picture on screen, keep that picture and where the place is. You are not shown the picture. Returns a listing id to give make_guide for that stay.",
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        return captureListing(user.id, session)
      },
    },
    {
      name: 'read_guide',
      description: "Read a hotel guide you made for this person: every option with its number, room, prices, when each price was read, and its listing link. To book from a guide (\"Book option 3 from my Udaipur guide ... (guide K7f2Qa_x)\"), read it first and book exactly that option. If the name they gave does not match that number, ask which they meant.",
      input_schema: { type: 'object', properties: { page_id: { type: 'string' } }, required: ['page_id'], additionalProperties: false },
      async run(i) {
        const page = await pages.byId(String(i.page_id).trim())
        // Only the owner's own guides: a page id travels in a link anyone may be sent.
        const g = page && page.userId === user.id ? await pages.guide(page) : undefined
        if (!g) throw new Error(`There is no guide ${i.page_id} of theirs.`)
        return guideText(g, page!.id)
      },
    },
    {
      name: 'finish',
      description: 'Finish the task with a short result for the person: what was done, key details (times, prices, confirmation numbers), links or screenshot ids worth sending. Also when it cannot be done: say what you found and why. success is true when you bring back something they can use, even if part is missing or unchecked (say which part); false only when you come back with nothing they asked for, or the thing they wanted done did not happen. checked names every site you looked at for it (one, or up to three when you compared prices), so the person hears where the prices came from.',
      input_schema: {
        type: 'object',
        properties: {
          result: { type: 'string' },
          success: { type: 'boolean' },
          checked: { type: 'array', items: { type: 'string' }, description: 'The sites you looked at, by name, e.g. ["MakeMyTrip", "Cleartrip", "IndiGo\'s own site"]. Leave it empty when no site was used.' },
        },
        required: ['result', 'success', 'checked'],
        additionalProperties: false,
      },
      async run(i) {
        const result = withChecked(String(i.result), i.checked)
        // Report only what the page shows: after a change, look before saying what happened.
        if (s.unverified && !s.verifyAsked && i.success) {
          s.verifyAsked = true
          return 'Not finished: the page changed since you last looked at it. Look now (browser_read, browser_find or a screenshot), check it shows exactly what you are about to report, then finish with what it shows.'
        }
        s.finishAttempts++
        // An order this task pressed pay for with their yes, not in the ledger yet (orders/ledger.ts).
        const placed = i.success ? await unrecorded(task) : undefined
        let details: PageDetails = {}
        // Did it happen? Check a claim of a booking or order against the page.
        if ((s.ordered || CLAIMS_DONE.test(result)) && session.open && s.finishAttempts === 1) {
          const page = await session.page()
          const seen = await outline(page, session.secrets, 10_000)
          const v = await decide<{ supported: boolean; missing: string } & PageDetails>({
            userId: user.id,
            purpose: 'did_it_happen',
            // A search that says "nothing is booked" has nothing to prove. Once an order was actually placed in
            // this run, there is no such let-off: "ordered, nothing paid yet" must still be on the page.
            system: `You check an assistant's claim against the web page it is on. Answer whether the page shows the claimed outcome (an order placed, a booking confirmed, a payment made). A checkout or cart page does not count as done.${s.ordered ? '' : ' If the claim says that nothing was ordered, booked or paid (a search, a shortlist, a price check, a sign-in), there is nothing to check: answer supported=true.'}${placed ? PAGE_DETAILS_ASK : ''}`,
            input: `Claim:\n${result}\n\nCurrent page:\n${seen}`,
            schema: placed
              ? { type: 'object', properties: { supported: { type: 'boolean' }, missing: { type: 'string' }, ...PAGE_DETAILS_SCHEMA }, required: ['supported', 'missing', ...Object.keys(PAGE_DETAILS_SCHEMA)], additionalProperties: false }
              : { type: 'object', properties: { supported: { type: 'boolean' }, missing: { type: 'string' } }, required: ['supported', 'missing'], additionalProperties: false },
          })
          details = v
          if (!v.supported) return `Not finished: the page does not show this yet (${v.missing}). Check the order or booking (e.g. the site's orders page or a confirmation email), then finish again with what you actually see.`
          // The page showed how it ended, done or not: a payment this task made is no longer in doubt.
          for (const a of await questions.unsettled({ userId: user.id, taskId: task.id })) await questions.merge(a.id, { outcome: i.success ? 'placed' : 'not_placed' })
        }
        // Recorded only once the page shows the order placed: what "my usual" is read from. When the check above did
        // not run on this finish (a second finish, or a result with no word of an order), the page is read for the
        // ledger alone, which never holds the finish back.
        if (placed && details.placed === undefined && session.open) {
          details = await decide<PageDetails>({ userId: user.id, purpose: 'order_details', system: PAGE_DETAILS_SYSTEM, input: `Result:\n${result}\n\nCurrent page:\n${await outline(await session.page(), session.secrets, 10_000)}`, schema: PAGE_DETAILS_FULL_SCHEMA })
            // The ledger is never a reason the task cannot finish: a read that failed records nothing.
            .catch((err) => (console.error('[orders] page details', String(err).slice(0, 160)), {}))
        }
        const window = placed && details.placed ? await recordPlaced(user, task, placed, details) : undefined
        await tasks.update(task.id, { status: i.success ? 'done' : 'failed', result, waitingFor: null })
        await events.add(user.id, i.success ? 'task_done' : 'task_failed', { taskId: task.id, title: task.title, result, error: i.success ? undefined : result, replyTo: task.startedBy, screenshots: worthSending(result, session.screenshots), ...(window ? { window } : {}) })
        s.stop = true
        return 'Done.'
      },
    },
  ]
  // A task begun for a deadline from mail is kept to the sites of the sign-in it was started on (kept.ts).
  return keptOn([...tools, ...(await Promise.all(extraTaskTools.map((f) => f(user, task, { stop: () => { s.stop = true } })))).flat()], session, onlyOn(task.instructions))
}

/**
 * A result with the sites it came from at its end ("Checked MakeMyTrip, Cleartrip and IndiGo's own site."). Added in
 * code rather than left to the wording, so the assistant can always say where a price came from: a person who is
 * not told that only one seller was searched cannot know a better price was missed.
 */
function withChecked(result: string, checked: unknown): string {
  const seen = new Set<string>()
  const sites = (Array.isArray(checked) ? checked : []).map((c) => String(c).trim()).filter((c) => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase()))
  if (!sites.length) return result
  const list = sites.length === 1 ? sites[0] : `${sites.slice(0, -1).join(', ')} and ${sites.at(-1)}`
  return `${result.trimEnd()}\n\nChecked ${list}.`
}

/** "https://www.Blinkit.com/cart" → "blinkit.com" */
export function siteKey(site: string): string {
  return site.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0] ?? ''
}

/** What a task worker is told: the task, the person, what is known about them. Exported for tests. */
export async function taskInput(user: User, task: Task, resume?: string): Promise<string> {
  const rules = await memory.rules(user.id)
  // What is known about the person comes with every task, not only what the assistant thought to pass on.
  const about = `${task.title} ${task.instructions ?? ''}`
  const knownNow = await known(user.id, about)
  const shown = new Set(knownNow.groups.flatMap((g) => g.notes.map((m) => m.id)))
  const related = (await memory.search(user.id, about, 12 + shown.size, { except: ['rule', 'howto'] })).filter((m) => !shown.has(m.id)).slice(0, 12)
  const sites = await memory.howToSites(user.id)
  const bought = await pastOrdersText(user, about)
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: user.timeZone, dateStyle: 'full', timeStyle: 'short' }).format(new Date())
  return [
    `Task: ${task.title}`,
    `Instructions: ${task.instructions ?? task.title}`,
    `\nThe person: ${user.name ?? 'unknown name'}${user.birthDate ? `, born ${bornOn(user.birthDate)}` : ''}; country ${user.country ?? 'unknown'}; time zone ${user.timeZone} (now ${local}); phone ${user.phone}; email for sign-ups (their Impulse email address): ${user.agentEmail ?? 'none'}${user.email ? `; personal email ${user.email}` : ''}.`,
    // What it writes to them is in Impulse's words, so it speaks of itself as Impulse does to this person (their chosen voice).
    selfLine(personaFor(user)) ? `\nWhen you write to them you write as Impulse. ${selfLine(personaFor(user))}` : '',
    rules.length ? `\nHouse rules:\n${rules.map((r) => `- ${r.text}`).join('\n')}` : '',
    ...knownNow.groups.map((g) => `\n${g.title}:\n${g.notes.map((m) => `- ${m.subject ? `${m.subject}: ` : ''}${m.text}`).join('\n')}`),
    related.length ? `\nWhat else is known that may help:\n${related.map((m) => `- ${m.subject ? `${m.subject}: ` : ''}${m.text}`).join('\n')}` : '',
    knownNow.more ? `(${knownNow.more} more notes about them are not shown here; recall finds them.)` : '',
    bought ? `\nWhat they bought before (their usual first; past_orders finds the rest):\n${bought}` : '',
    vault ? `\nVault (use fill_from_vault with these ids):\n${await vault.list(user.id)}` : '',
    sites.length ? `\nYou have saved know-how for these sites (read it with site_know_how before working on one): ${sites.join(', ')}` : '',
    task.notes ? `\nYour notes so far:\n${task.notes}` : '',
    resume ? `\nResumed. ${resume}` : '',
  ].filter(Boolean).join('\n')
}

/**
 * The pictures of a finished task that go on to the person: the ones its result names. A task looks at the
 * screen many times on the way (a sign-in box, a search page), and those are not for sending: a person was
 * once sent the code-entry screen, with their number on it, as a picture of their cart. When the result names
 * none, the last look is offered, which is the state it finished in.
 */
export function worthSending(result: string, taken: string[]): string[] {
  const named = taken.filter((id) => result.includes(id))
  return named.length ? named : taken.slice(-1)
}

/**
 * Keeps the person posted on a long task without flooding the chat: one short line once it has run 90
 * seconds with nothing said, at most one more a few minutes later, only when there is new progress to tell,
 * never within a minute of anything else Impulse sent them, and never within 150 seconds of a progress line
 * from another of their tasks. Tasks Impulse began by itself say nothing.
 */
export interface Posted { startedAt: number; count: number; lastAt: number; lastNote: string }
export async function postProgress(task: Task, user: User, p: Posted, now = Date.now(), phrase: typeof decide = decide): Promise<boolean> {
  if (String(task.instructions ?? '').includes(ON_ITS_OWN)) return false
  if (now - p.startedAt < 90_000 || p.count >= 2 || now - p.lastAt < 150_000) return false
  const t = await tasks.byId(task.id)
  if (!t || t.status !== 'running') return false
  const note = (t.notes ?? '').trim().split('\n').filter((l) => l && !l.startsWith('[')).at(-1) ?? ''
  if (!note || note === p.lastNote) return false
  const last = (await messages.recent(user.id, 1))[0]
  if (last && last.direction === 'out' && now - last.createdAt.getTime() < 60_000) return false
  // Several of their tasks may be running at once: the spacing holds across all of them, not per task.
  const lastLine = await messages.lastNoticeAt(user.id, 'progress')
  if (lastLine && now - lastLine.getTime() < 150_000) return false
  p.count++
  p.lastAt = now
  p.lastNote = note
  const out = await phrase<{ line: string }>({
    userId: user.id,
    purpose: 'task_progress',
    model: config.models.fast,
    system: `Turn a work note into one short, friendly progress line for the person the work is for, as their assistant texting them: under 15 words, plain, present tense ("Logged in to Swiggy, adding your items now."). No promises of how long it will take, no ids, no internal details.${user.language ? ` Write in ${user.language}.` : ''}${selfLine(personaFor(user)) ? ` ${selfLine(personaFor(user))}` : ''}`,
    input: `Task: ${task.title}\nLatest note: ${note}`,
    schema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'], additionalProperties: false },
  })
  if (!out.line.trim()) return false
  await sendToUser(user, { kind: 'text', text: out.line.trim() }, { origin: 'task', taskId: task.id, notice: 'progress', ...(task.channel ? { channel: task.channel } : {}) })
  // The task's page carries what the chat said (shared/task.ts, "Decisions and updates").
  await tasks.addUpdate(task.id, user.id, out.line.trim()).catch((err) => console.warn('[task] could not keep an update', String(err).slice(0, 160)))
  return true
}

/**
 * How long one run of a task may take. A run is fifty steps at most, but one call that never returns (a browser that
 * hangs, a connection that stalls) kept it heartbeating for ever: its worker held, the task "running" with nothing
 * moving, and the person waiting. Tests shorten it.
 */
export const taskLimits = { runMs: 40 * 60_000 }

/** Thrown when a run passes taskLimits.runMs. */
class RanTooLong extends Error {
  constructor() {
    super('it ran too long without finishing')
  }
}

export async function runTask(job: Job, heartbeat: () => Promise<void> = async () => {}): Promise<void> {
  const { taskId } = job.payload as { taskId: string }
  const task = await tasks.byId(taskId)
  if (!task || task.status === 'cancelled' || task.status === 'done') return
  const user = await users.byId(task.userId)
  if (!user) return
  // A bank's code they sent is taken out of what the model is shown and held for enter_bank_code to type once.
  const taken = await takeBankCode(task, job.payload ? (job.payload as { resume?: string }).resume : undefined)
  const resume = taken.resume
  // Additions already in the notes are part of what this run is given at its start. A payment an earlier run of
  // this task made, with its outcome not yet seen, counts as ordered here too: the finish is checked against it.
  const paid = (await questions.unsettled({ userId: user.id, taskId: task.id })).length > 0
  const s: RunState = { stop: false, ordered: paid, careful: task.careful, finishAttempts: 0, cancelled: false, added: addedIn(task.notes).length, lessons: new Set(), ...(taken.code ? { bankCode: taken.code } : {}) }
  const session = openSession(() => acquireBrowser(user.id, !!resume, { id: task.id, title: task.title }))
  if (taken.code) session.secrets.add(taken.code)
  let handOver = false
  const posted: Posted = { startedAt: Date.now(), count: 0, lastAt: 0, lastNote: '' }
  const beat = setInterval(() => {
    void heartbeat().catch((err) => console.warn('[task] heartbeat', String(err).slice(0, 160)))
    void postProgress(task, user, posted).catch((err) => console.warn('[task] progress', String(err).slice(0, 160)))
    void tasks.byId(task.id).then((t) => {
      if (t?.status === 'cancelled') s.cancelled = true
    }, (err) => console.warn('[task] status', String(err).slice(0, 160)))
  }, 20_000)
  let limit: NodeJS.Timeout | undefined
  let over = false
  try {
    const run = runAgent({
      userId: user.id,
      purpose: 'task',
      // Steps that pay, order or book run on the most careful model; finding things and filling a cart on a faster one.
      model: s.careful ? config.models.main : config.models.clicks,
      // With what tasks have learned from what went wrong before (improve/lessons.ts).
      system: TASK_SYSTEM + (await generalLessons((s.lessons ??= new Set()))),
      tools: await taskTools(user, task, session, s),
      computer: (() => {
        const act = computerFor(session, user.id)
        return async (name: string, input: Record<string, unknown>) => {
          const out = await act(name, input)
          if (name === 'screenshot' || name === 'zoom') s.unverified = false
          else if (!['cursor_position', 'mouse_move', 'wait'].includes(name)) s.unverified = true
          return out
        }
      })(),
      sequential: ['browser_open', 'browser_click', 'browser_type', 'browser_select', 'browser_press', 'browser_back', 'fill_from_vault', 'place_order', 'capture_listing'],
      pageMark: async () => (session.open ? (await session.page()).url() : ''),
      input: await taskInput(user, task, resume),
      effort: 'medium',
      maxTurns: 50,
      // Also when this copy of the app has been asked to stop: the run ends between two steps (never inside
      // one, so never half-way through a payment) and another copy carries on.
      shouldStop: () => s.stop || s.cancelled || leaving.now,
      abandoned: () => over,
      interject: (tool) => newlyAdded(task.id, s, tool),
      interjectAsMessage: true,
      guard: guardFor(async () => ({ userId: user.id, request: await requestOf(task, resume), rules: (await memory.rules(user.id)).map((r) => r.text) })),
    })
    // At the limit the run is stopped before its next step and its browser closed (finally, below), so a call that
    // does return late can do nothing more; what it ends with is only logged.
    const r = await Promise.race([run, new Promise<never>((_, no) => (limit = setTimeout(() => no(new RanTooLong()), taskLimits.runMs)))]).catch((err) => {
      if (err instanceof RanTooLong) {
        s.stop = over = true
        run.catch((e) => console.warn(`[task] ${task.id.slice(0, 8)} ended after its limit:`, String(e).slice(0, 160)))
      }
      throw err
    })
    if (!s.stop && !s.cancelled && leaving.now) {
      const where = session.open ? (await session.page().then((p) => p.url()).catch(() => '')) : ''
      const at = session.where?.() ?? {}
      const abroad = at.country && at.home && at.country !== at.home ? `, browser online from ${at.country}` : ''
      await tasks.note(task.id, `[handed over${where ? ` at ${where}` : ''}${abroad}] the server running this task was stopped between two steps; another carries on`)
      handOver = true
    } else if (!s.stop && !s.cancelled) {
      // Ran out of turns or refused without finishing.
      const why = r.refused ? 'it was declined by the safety checks' : 'it ran too long without finishing'
      await tasks.update(task.id, { status: 'failed', result: why })
      await events.add(user.id, 'task_failed', { taskId: task.id, title: task.title, error: `${why}${s.ordered ? '. An order may have been placed; check before retrying.' : ''}`, replyTo: task.startedBy })
    }
  } catch (err) {
    await tasks.update(task.id, { status: 'failed', result: String(err).slice(0, 500) })
    await events.add(user.id, 'task_failed', { taskId: task.id, title: task.title, error: `${String(err).slice(0, 300)}${s.ordered ? ' An order may have been placed; check before retrying.' : ''}`, replyTo: task.startedBy })
  } finally {
    clearTimeout(limit)
    clearInterval(beat)
    // Before the browser goes, while what it typed from the vault is still known (removed from any case kept).
    await afterRun(user.id, task.id, { site: s.site, lessons: s.lessons ?? new Set(), secrets: session.secrets }).catch((e) => console.error('[task] learning record', String(e).slice(0, 160)))
    // Bounded: closing a browser that hangs must not hold the run past its limit.
    await Promise.race([session.close(), new Promise((r) => setTimeout(r, 30_000).unref())])
    // Only once the browser has been let go: the copy that carries on must find it free, not take a
    // throwaway copy of it.
    if (s.escalate) {
      await tasks.update(task.id, { careful: true })
      await jobs.add('task_run', user.id, { taskId: task.id, resume: s.escalate })
    }
    if (handOver) {
      await jobs.add('task_run', user.id, {
        taskId: task.id,
        resume: 'The server you were running on was restarted between two of your steps. Nothing was lost: your notes and the browser are as you left them. Look at the page to see where things stand, then carry on. Do not repeat a step that already succeeded, and never pay or order a second time.',
      })
    }
  }
}

/**
 * The bank's code in the answer a task resumes with, when it is waiting for one (ask_bank_code). The code is taken
 * out of what the model is shown, so it can only be typed by enter_bank_code, once; each ask takes one code.
 */
export async function takeBankCode(task: Task, resume: string | undefined): Promise<{ code?: string; resume?: string }> {
  if (!resume) return { resume }
  const [a] = await questions.unsettled({ userId: task.userId, taskId: task.id })
  const m = (a?.meta ?? {}) as Record<string, unknown>
  // The first run of four to eight digits that is not an amount ("the code for the ₹1250 payment is 482913").
  const code = [...resume.matchAll(/\b\d{4,8}\b/g)].find((m) => !/([₹$€£¥]|\b(rs\.?|inr|usd|eur|gbp))\s?$/i.test(resume.slice(0, m.index)))?.[0]
  if (!a || !m.codeAsk || m.codeGiven || !code) return { resume }
  await questions.merge(a.id, { codeGiven: true })
  return { code, resume: resume.replace(new RegExp(`\\b${code}\\b`, 'g'), '[the code they sent, which enter_bank_code types for you]') }
}

/**
 * When a bank's code was asked for and the page's time is up: a task still waiting for that code is stopped, and
 * the person told. The payment was not finished, and nothing is paid there again before its orders page is checked.
 */
export async function bankCodeLate(job: Job): Promise<void> {
  const { taskId, approvalId, ask } = job.payload as { taskId: string; approvalId: string; ask: string }
  const a = await questions.byId(approvalId)
  const m = (a?.meta ?? {}) as Record<string, unknown>
  if (!a || m.codeAsk !== ask || m.codeGiven) return
  const why = `The bank's code did not come within ${m.codeMinutes} minute${m.codeMinutes === 1 ? '' : 's'}, so the payment to ${m.seller} was not finished. Before any new try, its orders page is checked so nothing is paid twice.`
  // Only while it still waits: an answer that came at the same moment resumed it, and wins.
  const [stopped] = await q<{ title: string; started_by: string | null }>(`UPDATE tasks SET status = 'failed', result = $2, waiting_for = NULL, updated_at = now() WHERE id = $1 AND status = 'waiting_on_user' RETURNING title, started_by`, [taskId, why])
  if (!stopped) return
  await events.add(a.userId, 'task_failed', { taskId, title: stopped.title, error: why, replyTo: stopped.started_by })
}

/** A task whose worker died mid-run: never re-run blindly; tell the person and check. */
export async function reportOrphan(job: Job) {
  const { taskId } = job.payload as { taskId: string }
  const task = await tasks.byId(taskId)
  // Only one that was running: a task waiting on the person had finished its run (it asked them and stopped), and
  // their answer still resumes it.
  if (task?.status === 'running') {
    await tasks.update(task.id, { status: 'failed', result: 'interrupted' })
    await events.add(task.userId, 'task_failed', { taskId: task.id, title: task.title, error: STRANDED, replyTo: task.startedBy })
  }
}

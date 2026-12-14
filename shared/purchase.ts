// What a checkout page asks to be paid, and whether a button pays, read the same way on the server (src/agent/task.ts)
// and on the phone (mobile/src/local/browser). Nothing is paid without the person's yes, used once, still fresh, and
// for no less than the page now asks: these are the rules both check that by.
import { moneyIn } from './money.ts'

/** How long a yes to a purchase holds: past it, the person is asked again before anything is paid. */
export const APPROVAL_HOLDS_MS = 30 * 60_000

/** A button that says it leads on to the payment step and does not itself pay: "Proceed to Pay", "Continue to payment". */
export const TO_PAYMENT = /^\s*(proceed|continue|go|next)\b[^\n]{0,20}\b(pay|payment|checkout)\b/i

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

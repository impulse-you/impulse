// Taking everything personal out of a case before it is kept (cases.ts). Two parts, both plain rules with no model:
// the redactor replaces what it recognises (links, emails, numbers, codes, addresses, titled names and the values
// known to be this person's), and the check looks again with wider rules. A case the check still finds anything in
// is not kept at all: losing a case costs nothing, keeping someone's details would.

const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/giu
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu
/** A street address: a house number, a few words, then a word that names a street or a block. */
const STREET_WORDS = 'street|st|road|rd|avenue|ave|lane|ln|boulevard|blvd|nagar|marg|colony|sector|apartments?|apt|flat|society|layout'
const ADDRESS = new RegExp(`(?<![\\p{L}\\p{N}])\\d+[A-Za-z]?(?:[\\s,/-]+[\\p{L}.]+){0,5}?\\s+(?:${STREET_WORDS})(?![\\p{L}\\p{N}])\\.?`, 'giu')
/** A word that mixes letters and digits: a booking reference, a username, an order id. */
const CODE = /(?<![\p{L}\p{N}_-])(?=[\p{L}_-]*\p{N})(?=[\p{N}_-]*\p{L})[\p{L}\p{N}_-]{4,}(?![\p{L}\p{N}_-])/gu
/** Digits, perhaps spaced or dashed: a phone, card or account number, a code, a postcode. */
const DIGITS = /\+?\d[\d\s().-]*\d/g
const TITLED = /(?<![\p{L}])(?:Mr|Mrs|Ms|Miss|Mx|Dr|Shri|Smt|Sri)\.?\s+\p{Lu}[\p{L}'-]+(?:\s+\p{Lu}[\p{L}'-]+)?/gu
/**
 * A capitalised word inside a sentence: a name nothing else knows of ("send flowers to Anjali Mehta"), and also a
 * shop's or a place's. Both go: the site a case is about has a column of its own, and a name kept is far worse than
 * a shop lost. Short capitals (OTP, UPI) and "I" stay.
 */
const CAPITALISED = /(?<=[^.!?\s]\s+)\p{Lu}\p{Ll}[\p{L}\p{M}'’-]*/gu
/** Words in another script than the Latin one, which the rules above cannot read. */
const OTHER_SCRIPT = /(?:[^\P{L}\p{Script=Latin}]\p{M}*)+/gu

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The person's own values, whole and in any case, longest first so a full name goes before a part of it. */
function knownPattern(known: Iterable<string>): RegExp | undefined {
  const values = [...new Set([...known].map((v) => v.trim()).filter((v) => v.length >= 3))].sort((a, b) => b.length - a.length)
  return values.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${values.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu') : undefined
}
const hostOf = (link: string) => {
  try {
    return new URL(/^www\./i.test(link) ? `https://${link}` : link).hostname.replace(/^www\./, '')
  } catch {
    return '[link]'
  }
}

/** `text` with everything personal it recognises replaced. `known` holds this person's own values (names, logins). */
export function redact(text: string, known: Iterable<string> = []): string {
  const mine = knownPattern(known)
  let out = text.replace(LINK, (l) => hostOf(l)).replace(EMAIL, '[email]')
  if (mine) out = out.replace(mine, '[personal]')
  return out
    .replace(TITLED, '[name]')
    .replace(ADDRESS, '[address]')
    .replace(CAPITALISED, '[name]')
    .replace(OTHER_SCRIPT, '[words]')
    .replace(CODE, '[code]')
    .replace(DIGITS, (d) => (d.replace(/\D/g, '').length >= 3 ? '[number]' : d))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * What in `text` still looks personal, or undefined when nothing does. Wider than the redactor: any street word, any
 * run of three digits, any link with a path, any of the person's own values. Read one sentence or part at a time: a
 * label at the start of a line would pass for a name inside a sentence.
 */
export function looksPersonal(text: string, known: Iterable<string> = []): string | undefined {
  if (/@/.test(text)) return 'an email'
  if (/https?:|\w[?&=]\w/.test(text)) return 'a link'
  if ([...text.matchAll(DIGITS)].some((m) => m[0].replace(/\D/g, '').length >= 3)) return 'a number'
  if (new RegExp(CODE.source, 'u').test(text)) return 'a code'
  if (new RegExp(`(?<![\\p{L}])(?:${STREET_WORDS}|pin ?code|zip ?code|postcode|house no)(?![\\p{L}])`, 'iu').test(text)) return 'an address'
  if (new RegExp(TITLED.source, 'u').test(text) || new RegExp(CAPITALISED.source, 'u').test(text)) return 'a name'
  if (new RegExp(OTHER_SCRIPT.source, 'u').test(text)) return 'words it cannot read'
  const mine = knownPattern(known)
  if (mine && new RegExp(mine.source, 'iu').test(text)) return 'something of theirs'
  return undefined
}

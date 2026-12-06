// What must never be kept as a note read from a connected account: an ID document's number, a card or account
// number, and health details. These belong in the vault, sealed, through the paths that put them there (the travel
// profile from mail, what the person types in), or nowhere. The model reading the mail is told the same, and this
// check is the code that holds it: a note it catches is dropped whole, never kept with the number blanked out, so
// nothing beside the number (whose card, which condition) is kept either.
//
// Plain rules, no model. Dates, times, amounts, flight numbers, order numbers and the last four digits of a card
// are not sensitive and pass.

/** Words that name an ID document or an account, which make a long number or code beside them sensitive. */
const ID_WORDS = /(?<![\p{L}])(?:passport|aadhaa?r|pan(?: card| number| no)|ssn|social security|national (?:id|insurance)|driv(?:ing|er'?s) licen[cs]e|voter id|visa (?:number|no)|tax id|account (?:number|no)|a\/c|acct|iban|routing (?:number|no)|sort code|ifsc|card (?:number|no)|cvv|cvc|upi pin|pin (?:number|code is))(?![\p{L}])/iu
/**
 * A number of six digits or more (spaces and dashes allowed inside, but not running into a time, so a date and a
 * time are not one long number), or a code of six or more with digits in it.
 */
const LONG_CODE = /\d(?:[\s-]?\d){5,}(?![\d:])|(?<![\p{L}\p{N}])(?=[\p{L}\p{N}]*\d)[\p{L}\p{N}]{6,}(?![\p{L}\p{N}])/u
/** Numbers shaped like an ID wherever they appear: an SSN, an Indian PAN, an IBAN. */
const ID_SHAPES = [/(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/, /(?<![A-Z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Z0-9])/, /(?<![A-Z0-9])[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?![A-Z0-9])/]
/** Health details: a condition, a medicine, a test and its result, care of the mind. An appointment alone is not. */
const HEALTH = /(?<![\p{L}])(?:diagnos\w*|prescri\w*|medicat\w*|medicine|dosage|\d+\s?mg|blood (?:test|report|sugar|pressure)|lab (?:test|report|result)s?|test results?|biopsy|hiv|cancer|tumou?r|diabet\w*|pregnan\w*|therap(?:y|ist)|psychiatr\w*|depress\w*|anxiety|chemo\w*|insulin|ivf|fertility|x-ray|mri|ct scan|positive for)(?![\p{L}])/iu

/** Whether a run of 13 to 19 digits passes the Luhn check card numbers carry. */
function cardNumberIn(text: string): boolean {
  for (const m of text.matchAll(/(?:\d[\s-]?){13,19}/g)) {
    const digits = m[0].replace(/\D/g, '')
    if (digits.length < 13 || digits.length > 19) continue
    let sum = 0
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i])
      if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2
      sum += d
    }
    if (sum % 10 === 0) return true
  }
  return false
}

/** Why `text` must not be kept as a note, or undefined when it may be. */
export function sensitive(text: string): 'an ID or account number' | 'a card number' | 'a health detail' | undefined {
  if (HEALTH.test(text)) return 'a health detail'
  if (cardNumberIn(text)) return 'a card number'
  if (ID_SHAPES.some((re) => re.test(text))) return 'an ID or account number'
  if (ID_WORDS.test(text) && LONG_CODE.test(text)) return 'an ID or account number'
  return undefined
}

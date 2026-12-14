// What is never kept as a note, in two halves:
// - Numbers that identify or pay: an ID document's, passport, card or bank account number, a code, a password. Never
//   kept on any path, what the person said included (identifying): they belong in the vault, sealed, through the
//   paths that put them there (a secure link), and the agent is told to offer it.
// - Health details: a condition, a medicine, a test and its result, care of the mind. Never kept from what was
//   noticed in a connected account (healthDetail, and sensitive for both), but kept when the person tells Impulse
//   themselves: people rightly ask it to remember an allergy or a diet, and trusted contacts are told dietary needs.
// The models reading mail and writing summaries are told the same, and these checks are the code that holds it: a
// note caught is dropped whole, never kept with the number blanked out, so nothing beside it (whose card, which
// condition) is kept either.
//
// Plain rules, no model. Dates, times, amounts, flight numbers, order numbers and the last four digits of a card
// are not sensitive and pass.

/** Words that name an ID document or an account, which make a long number or code beside them sensitive. */
const ID_WORDS = /(?<![\p{L}])(?:passport|aadhaa?r|pan(?: card| number| no)|ssn|social security|national (?:id|insurance)|driv(?:ing|er'?s) licen[cs]e|voter id|visa (?:number|no)|tax id|account (?:number|no)|a\/c|acct|iban|routing (?:number|no)|sort code|ifsc|card (?:number|no)|cvv|cvc|upi pin|pin (?:number|code is)|loyalty|frequent fl[iy]er|member(?:ship)? (?:number|no|id)|known travell?er|redress|ktn|global entry)(?![\p{L}])/iu
/**
 * A number of six digits or more (spaces and dashes allowed inside, but not running into a time, so a date and a
 * time are not one long number), or a code of six or more with digits in it.
 */
const LONG_CODE = /\d(?:[\s-]?\d){5,}(?![\d:])|(?<![\p{L}\p{N}])(?=[\p{L}\p{N}]*\d)[\p{L}\p{N}]{6,}(?![\p{L}\p{N}])/u
/** Numbers shaped like an ID wherever they appear: an SSN, an Indian PAN, an IBAN. */
const ID_SHAPES = [/(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/, /(?<![A-Z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Z0-9])/, /(?<![A-Z0-9])[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?![A-Z0-9])/]
/** Health details: a condition, a medicine, a test and its result, care of the mind. An appointment alone is not. */
const HEALTH = /(?<![\p{L}])(?:patholog\w*|thyroid|hba1c|cholesterol|lipid profile|ha?emoglobin|radiolog\w*|ultrasound|ecg|antibiotic\w*|paracetamol|ibuprofen|dolo \d+|crocin|diagnos\w*|prescri\w*|medicat\w*|medicine|dosage|\d+\s?mg|blood (?:test|report|sugar|pressure)|lab (?:test|report|result)s?|test results?|biopsy|hiv|cancer|tumou?r|diabet\w*|pregnan\w*|therap(?:y|ist)|psychiatr\w*|depress\w*|anxiety|chemo\w*|insulin|ivf|fertility|x-ray|mri|ct scan|positive for)(?![\p{L}])/iu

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

/**
 * A code or a password given with its value ("the OTP is 482913", "password is hunter22", "PIN 4821"). The value must
 * hold a digit, so "uses a password manager" is not one.
 */
const SECRET = /(?<![\p{L}])(?:password|passcode|passwd|pin|otp|one[- ]time (?:password|passcode|code|pin)|verification code|security code|login code)(?![\p{L}])(?:\s+(?:is|was|code))?\s*[:=]?\s*(?=[^\s]*\d)[^\s]{4,}/iu

/**
 * A number given right after what it numbers, with nothing but a mark between: "account 50100123456789",
 * "customer ID 8765432", "policy number 12345678". Seven or more digits, so an order or flight number with its own
 * word ("order 4038201") is not one, and neither is "ID card photo".
 */
const NUMBERED = /(?<![\p{L}])(?:account|a\/c|acct|customer (?:id|no|number)|client (?:id|no|number)|member(?:ship)? (?:id|no|number)|policy(?: (?:no|number))?|loan (?:no|number|account)|folio(?: no| number)?)(?![\p{L}])\s*(?:#|no\.?|:)?\s*\d(?:[\s-]?\d){6,}/iu
/** A UPI ID ("name@okaxis"): a handle at a bank's word, with no dot after the @, as an email address would have. */
const UPI_ID = /(?<![\w.@-])[\w.-]{2,}@[a-z]{2,}(?![\w.@-])/i

export type Identifying = 'an ID or account number' | 'a card number' | 'a code or password'

/** Why `text` holds a number that identifies or pays, which is never kept on any path, or undefined. */
export function identifying(text: string): Identifying | undefined {
  if (cardNumberIn(text)) return 'a card number'
  if (ID_SHAPES.some((re) => re.test(text))) return 'an ID or account number'
  if (ID_WORDS.test(text) && LONG_CODE.test(text)) return 'an ID or account number'
  if (NUMBERED.test(text) || UPI_ID.test(text)) return 'an ID or account number'
  if (SECRET.test(text)) return 'a code or password'
  return undefined
}

/** Whether `text` holds a health detail, never kept from what was noticed in an account. */
export function healthDetail(text: string): 'a health detail' | undefined {
  return HEALTH.test(text) ? 'a health detail' : undefined
}

/** Why `text`, noticed in a connected account or written by a model about the person, must not be kept, or undefined. */
export function sensitive(text: string): Identifying | 'a health detail' | undefined {
  return healthDetail(text) ?? identifying(text)
}

/**
 * Why a note may not be kept, as the agent is told it, or undefined. A number that identifies or pays is never kept,
 * whoever said it: it is offered a place in the vault instead, as the prompt says for passwords and cards. What the
 * person says of their own health (an allergy, a diet) is theirs to have remembered, so only the numbers are checked.
 */
export function notKept(text: string): string | undefined {
  const why = identifying(text)
  return why ? `Not saved: it holds ${why}. Numbers like that are never kept as notes. Offer to keep it sealed in their vault instead (request_secure_link).` : undefined
}

// ---- What a message Impulse starts itself must not name ----------------------------------------------------------
// A message Impulse starts (a check-in, the evening note, a planned offer) can be read on a locked screen by whoever
// is near the phone, so it says "your 4 pm appointment" and lets the person ask. These are the private matters
// beyond a health detail and a number: where care is given, the mind, the law, intimacy and relationships, and money
// trouble. Plain words, no model, kept short so a false alarm is rare: a message held for one costs the agent one
// rewording, never the message (agent/discreet.ts).

/** Words that name a private matter: where care is given, the mind, the law, intimacy and relationships, money trouble. */
const PRIVATE = /(?<![\p{L}])(?:doctor|clinic|hospital|dentist|dental|gyn(?:a)?ecolog\w*|obstetric\w*|urolog\w*|oncolog\w*|dermatolog\w*|cardiolog\w*|psycholog\w*|counsell?(?:ing|or)|physio\w*|surgery|surgeon|rehab\w*|addiction|sobriety|suicid\w*|self[- ]harm|eating disorder|abortion|miscarriage|sexual health|lawyer|attorney|solicitor|lawsuit|court (?:date|hearing|case|order)|(?:in|to) court|custody|divorce|bail|arrest\w*|summons|probation|parole|legal notice|eviction|sex|sexual|condoms?|contracepti\w*|erectile|viagra|porn\w*|escort|dating|break[- ]?up|affair|debts?|overdue|overdrawn|overdraft|arrears|defaulted|loan default|bankrupt\w*|insolven\w*|collection agency|debt collector|repossess\w*|foreclos\w*|payday loan|insufficient funds|(?:cheque|check|emi|payment) (?:bounced|returned))(?![\p{L}])/iu
/** A doctor named by title ("Dr. Rao", "Dr Mehta"): the capital is what tells it from "dr" in a street name or a drive. */
const DOCTOR = /(?<![\p{L}])Dr\.?\s+\p{Lu}/u

/** Whether `text` names a private matter that is not a health detail or a number, or undefined. */
export function privateMatter(text: string): 'a private matter' | undefined {
  return PRIVATE.test(text) || DOCTOR.test(text) ? 'a private matter' : undefined
}

/**
 * Why `text` must not be in a message Impulse starts itself, which may be read on a locked screen, or undefined.
 * `word` is the word that named it, so the agent knows what to leave out; never given for a number, which is the
 * secret itself.
 */
export function notForLockScreen(text: string): { why: Identifying | 'a health detail' | 'a private matter'; word?: string } | undefined {
  const health = HEALTH.exec(text)?.[0]
  if (health) return { why: 'a health detail', word: health }
  const word = PRIVATE.exec(text)?.[0] ?? DOCTOR.exec(text)?.[0]
  if (word) return { why: 'a private matter', word: word.trim() }
  const id = identifying(text)
  return id ? { why: id } : undefined
}

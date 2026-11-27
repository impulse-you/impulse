// Which phone numbers Impulse will not call or text.
//
// A service that dials or texts numbers people give it is a target for toll fraud: the attacker owns (or
// shares the revenue of) a premium-rate, personal or offshore number, and gets the service to ring or text
// it. The loss is bounded by the daily limits, but it is paid in real money on every call.
//
// This is a block-list on purpose. The numbering data does not know every range, new ones are opened all the
// time, and a list of what is allowed would lock real people out. Businesses also publish toll-free and
// shared-cost numbers, which Concierge must be able to ring.
import { parsePhoneNumberFromString } from 'libphonenumber-js/max'

/** Number types nobody's own phone or an ordinary business line has, and that cost extra to reach. */
const NEVER = new Set(['PREMIUM_RATE', 'PERSONAL_NUMBER', 'PAGER', 'VOICEMAIL'])
/** Types that cannot be a person's mobile: nobody signs in with one, and a code texted to one only costs money. */
const NOT_A_PERSONS_PHONE = new Set(['TOLL_FREE', 'SHARED_COST', 'UAN'])

/**
 * The countries sharing +1 that Impulse rings (IMPULSE_CALL_NANP, default US and Canada). The rest of +1 is
 * some twenty Caribbean and Pacific countries, billed as international calls at many times the price.
 */
const nanp = () => (process.env.IMPULSE_CALL_NANP ?? 'US,CA').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)

/** Why Impulse will not ring this number, or nothing. Numbers the data does not know are let through. */
export function callNumberRefused(phone: string): string | undefined {
  const p = parsePhoneNumberFromString(phone)
  if (!p) return undefined
  const type = p.getType()
  if (type && NEVER.has(type)) return 'premium-rate and personal-forwarding numbers are not called'
  if (p.countryCallingCode === '1' && p.country && !nanp().includes(p.country)) return `numbers in ${p.country} are not called yet`
  return undefined
}

/** Why a sign-in code is not sent to this number, or nothing. */
export function codeNumberRefused(phone: string): string | undefined {
  const p = parsePhoneNumberFromString(phone)
  if (!p) return undefined
  const type = p.getType()
  if (type && (NEVER.has(type) || NOT_A_PERSONS_PHONE.has(type))) return 'Please use your own mobile number.'
  return undefined
}

/** The calling code of a number ("91"), for counting codes per country; "?" when it cannot be told. */
export const callingCodeOf = (phone: string): string => parsePhoneNumberFromString(phone)?.countryCallingCode ?? '?'

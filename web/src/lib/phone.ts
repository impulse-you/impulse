import { parsePhoneNumberFromString } from 'libphonenumber-js/min'

/** A phone number as people write it: +91 74053 23541, +1 205 261 1117. */
export function formatPhone(n?: string | null): string {
  if (!n) return '—'
  return parsePhoneNumberFromString(n)?.formatInternational() ?? n
}

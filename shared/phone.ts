// Phone numbers and the words about a sign-in code, as every client shows them: the web client
// (web/src/lib/phone.ts) and the Android app (mobile/) read this one copy.
import { parsePhoneNumberFromString } from 'libphonenumber-js/min'

/** A phone number as people write it: +91 74053 23541, +1 205 261 1117. */
export function formatPhone(n?: string | null): string {
  if (!n) return '—'
  return parsePhoneNumberFromString(n)?.formatInternational() ?? n
}

/**
 * The line under "Enter your code": where the code went, so someone waiting on a text knows to look in WhatsApp
 * (and the other way round). `via` is what the server says it used. A second code says it is a new one.
 */
/** Where to look for a code that was just sent, as a title: "Check WhatsApp", as Instinct says it. */
export const checkTitle = (via: string | undefined) => (via === 'whatsapp' ? 'Check WhatsApp' : via === 'sms' ? 'Check your texts' : 'Enter your code')

export function codeSentLine(via: string | undefined, to: string, again = false): string {
  const how = via === 'whatsapp' ? ' on WhatsApp' : via === 'sms' ? ' by text message' : ''
  // The number never breaks across two lines.
  return `We sent ${again ? 'a new' : 'a'} 6-digit code${how} to ${to.replace(/ /g, '\u00a0')}.`
}

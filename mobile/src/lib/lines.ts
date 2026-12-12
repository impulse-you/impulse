// The lines Impulse answers on, as rows in Settings: each opens its own app with Impulse's number. And the date a
// file shows. Rules with nothing of the phone in them.

export interface Line { key: string; label: string; value: string; url: string }

/** A number as a phone link takes it: its plus and digits only. */
const dial = (n: string) => `+${n.replace(/\D/g, '')}`

export function linesOf(numbers: { whatsapp?: string; telegram?: string; imessage?: string; call?: string }, agentEmail: string | null | undefined): Line[] {
  const rows: Line[] = []
  if (numbers.whatsapp) rows.push({ key: 'whatsapp', label: 'WhatsApp', value: numbers.whatsapp, url: `https://wa.me/${numbers.whatsapp.replace(/\D/g, '')}` })
  if (numbers.imessage) rows.push({ key: 'imessage', label: 'Messages', value: numbers.imessage, url: `sms:${dial(numbers.imessage)}` })
  if (numbers.telegram) rows.push({ key: 'telegram', label: 'Telegram', value: numbers.telegram, url: `https://t.me/${numbers.telegram.replace(/^@/, '')}` })
  if (numbers.call) rows.push({ key: 'call', label: 'Call', value: numbers.call, url: `tel:${dial(numbers.call)}` })
  if (agentEmail) rows.push({ key: 'email', label: 'Email', value: agentEmail, url: `mailto:${agentEmail}` })
  return rows
}

/** The link that rings Impulse's own number through the phone, or nothing when there is no number to call. */
export const callOf = (numbers: { whatsapp?: string; telegram?: string; imessage?: string; call?: string } | undefined) => (numbers?.call ? `tel:${dial(numbers.call)}` : undefined)

/** "10 Dec 2026": the day a file was last changed. */
export const fileDate = (at: string, locale?: string) => new Date(at).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })

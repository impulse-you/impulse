// The phone's contacts, made ready to send to Impulse (src/people/phonebook.ts on the server): each number read
// as its owner would dial it from the person's own country and written whole (E.164), nothing that is not a phone
// number, and no number twice. Rules with nothing of the phone in them.
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/min'

/** A contact as the phone gives it: only its name and numbers are asked for. */
export interface FromPhone { fullName?: string | null; phones?: Array<{ number?: string | null }> | null }
export interface Ready { name: string; phone: string }

/** How many contacts one request carries (the server's BATCH). */
export const BATCH = 500
/** How often the list is sent again while the app is in use. */
const SYNC_EVERY_MS = 7 * 86_400_000

export function prepare(list: FromPhone[], country: string): Ready[] {
  const seen = new Set<string>()
  const out: Ready[] = []
  for (const c of list) {
    for (const p of c.phones ?? []) {
      const parsed = p.number ? parsePhoneNumberFromString(p.number, country as CountryCode) : undefined
      // A short code (an ambulance, a bank's line) is not someone to find on Impulse.
      if (!parsed?.isValid() || seen.has(parsed.number)) continue
      seen.add(parsed.number)
      out.push({ name: (c.fullName ?? '').trim(), phone: parsed.number })
    }
  }
  return out
}

/** The list in pieces of at most `size`. An empty list is still one piece: the sync that says "there are none". */
export function batches<T>(list: T[], size = BATCH): T[][] {
  if (!list.length) return [[]]
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/** One or two letters for the circle beside a name, or "#" for a contact listed by number. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).map((w) => w.replace(/[^\p{L}]/gu, '')).filter(Boolean)
  if (!words.length) return '#'
  return (words[0]![0]! + (words[1]?.[0] ?? '')).toUpperCase()
}

/** Whether the list should be sent again: never sent, or sent more than a week ago. */
export const dueForSync = (last: number | undefined, now = Date.now()) => !last || now - last > SYNC_EVERY_MS

/** What a person reads before the phone asks: what is taken, what for, and how to undo it. */
export const CONTACTS_DISCLOSURE = 'Impulse uploads and keeps the names and phone numbers in your contacts. It uses them to show which of the people you know are on Impulse, to let you invite the others, and so you can ask Impulse to reach someone by name. They are not shared with anyone. You can disconnect and delete them anytime in Settings, under Privacy.'

/** The words that go with their link. */
export const inviteText = (link: string) => `Try Impulse with me. ${link}`

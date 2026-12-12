// Finding a country in the sign-in screen's list, and its flag.
import { COUNTRIES, type Country } from './countries'

/** A country's flag, from the two letters of its code. */
export const flag = (code: string) => String.fromCodePoint(...[...code.toUpperCase()].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65))

/** The countries a search finds: by name, by code, or by dialling code with or without its plus. */
export function findCountries(q: string, all: Country[] = COUNTRIES): Country[] {
  const s = q.trim().toLowerCase().replace(/^\+/, '')
  if (!s) return all
  return all.filter((c) => c.name.toLowerCase().includes(s) || c.code.toLowerCase() === s || c.dial.startsWith(s))
}

// How Impulse sounds: the accent its English is spoken in, by country.
// India: the owner chose a North Indian (Delhi) accent after hearing regional samples, 2026-11-27.
const ACCENTS: Record<string, string> = { IN: 'North Indian', US: 'American', GB: 'British', CA: 'Canadian', AU: 'Australian', NZ: 'New Zealand', IE: 'Irish', ZA: 'South African', SG: 'Singaporean', NG: 'Nigerian', PH: 'Filipino', PK: 'Pakistani', BD: 'Bangladeshi', LK: 'Sri Lankan', AE: 'Gulf', KE: 'Kenyan' }
const DIAL: Array<[string, string]> = [['+91', 'IN'], ['+44', 'GB'], ['+61', 'AU'], ['+64', 'NZ'], ['+353', 'IE'], ['+27', 'ZA'], ['+65', 'SG'], ['+234', 'NG'], ['+63', 'PH'], ['+92', 'PK'], ['+880', 'BD'], ['+94', 'LK'], ['+971', 'AE'], ['+254', 'KE'], ['+1', 'US']]

/** Where a well-spoken speaker of that accent is from, when "there" (the country) is too broad. */
const PLACES: Record<string, string> = { IN: 'from Delhi' }

const countryOf = (country: string | null | undefined, phone?: string) => country?.toUpperCase() || DIAL.find(([p]) => phone?.startsWith(p))?.[1]

/** "from Delhi", or "there". */
export function accentPlace(country: string | null | undefined, phone?: string): string {
  return PLACES[countryOf(country, phone) ?? ''] ?? 'there'
}

/**
 * The accent English should be spoken in for someone in a country (given as a two-letter code, or worked
 * out from a phone number): "a North Indian", "a British". A person should hear their assistant speak the way
 * people around them do, and a business should hear a caller who sounds local.
 */
export function accentFor(country: string | null | undefined, phone?: string): string | undefined {
  const code = countryOf(country, phone)
  const name = code ? ACCENTS[code] : undefined
  return name ? `${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name}` : undefined
}

/** The accents a person can choose for their voice notes, by name: "British", "North Indian". */
export const ACCENT_NAMES: string[] = [...new Set(Object.values(ACCENTS))]

/** The name of the accent English is spoken in where someone lives ("North Indian"), or undefined. */
export const accentNameFor = (country: string | null | undefined, phone?: string): string | undefined => ACCENTS[countryOf(country, phone) ?? '']

/** How a voice note sounds in a named accent: English in that accent, any other language as its own. */
export function accentStyle(name: string, place = 'there'): string {
  return `If the words are English, speak them with ${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name} accent, as a well-spoken person ${place} does. Otherwise speak the language as its own speakers do.`
}

/** How a voice note should sound when no style was asked for: English in their accent, any other language as its own. */
export function voiceNoteStyle(country: string | null | undefined, phone?: string): string | undefined {
  const name = accentNameFor(country, phone)
  return name ? accentStyle(name, accentPlace(country, phone)) : undefined
}

/**
 * The locale a voice should speak in for someone in a country (or with a number from it), such as en-IN: English
 * as it is spoken there. Undefined elsewhere.
 */
export function speechLocale(country: string | null | undefined, phone?: string): string | undefined {
  const code = country?.toUpperCase() || DIAL.find(([p]) => phone?.startsWith(p))?.[1]
  // The English locales the voice models are known to take; elsewhere the model hears and decides.
  return code && ['IN', 'US', 'GB', 'AU'].includes(code) ? `en-${code}` : undefined
}


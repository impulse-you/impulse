// Fixed values Impulse stores as short codes ("IN", "en", "non_binary", a Google permission's address), written as a
// person says them. The export never prints a stored code as it is kept (tests/export.test.ts holds this): a code
// tells how Impulse stores things, and it reads as a machine wrote it.
import { SCOPE_WORDS } from '../connect/oauth.ts'

const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
const languages = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })

/** "IN" is "India". A code that names no country is left out rather than shown as stored. */
export function countryName(code: string | null | undefined): string | undefined {
  if (!code) return undefined
  try {
    return regions.of(code.trim().toUpperCase())
  } catch {
    return undefined
  }
}

/** "en" is "English", "pt-BR" "Brazilian Portuguese". */
export function languageName(code: string | null | undefined): string | undefined {
  if (!code) return undefined
  try {
    return languages.of(code.trim())
  } catch {
    return undefined
  }
}

/** A place as kept ("Pune, Maharashtra, IN"), with its country named ("Pune, Maharashtra, India"). */
export function placeWords(place: string | null | undefined): string {
  if (!place) return ''
  return place.replace(/(^|,\s*)([A-Za-z]{2})$/, (all, sep: string, code: string) => {
    const name = countryName(code)
    return name ? `${sep}${name}` : all
  })
}

/** A city and a country code, as kept with a sign-in. */
export const cityAndCountry = (o: { city?: string | null; country?: string | null }) => [o.city, countryName(o.country)].filter(Boolean).join(', ')

export const GENDER_WORDS: Record<string, string> = { female: 'Female', male: 'Male', non_binary: 'Non-binary', unspecified: 'You chose not to say' }

/** The kinds of unasked message a person can turn off (agent/pace.ts SWITCHES), as they would name them. */
export const QUIET_WORDS: Record<string, string> = {
  nightly: 'the check the night before',
  thursday: 'weekend ideas on Thursdays',
  mail: 'notes about your mail',
  follow_ups: 'follow-ups',
  ideas: 'ideas',
}

/** A permission an account granted, in words that keep reading apart from changing; nothing for one with no words. */
export function permissionWords(scope: string): string | undefined {
  return SCOPE_WORDS[scope]
}

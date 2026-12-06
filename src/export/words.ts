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

/**
 * What a tool is, said as a person would, for the few the working text names most. Every tool's name is one
 * lowercase word or snake_case (tests/export.test.ts holds this against the tool sets), so a snake_case word in
 * working text is a code whether or not it is listed here, and reads "a step".
 */
const TOOL_WORDS: Record<string, string> = {
  start_task: 'a task', call_person: 'a call to you', call_business: 'a call to the business', ask_person: 'a question to you',
  web_search: 'a web search', watch_video: 'watching a video', browser_type: 'typing on the website', browser_click: 'a click on the website',
  browser_read: 'reading the website', browser_open: 'opening the website', send_image: 'sending a picture', share_file: 'sharing a file',
}
/** Folders of stored files, as a person would name what is in them. */
const FOLDER_WORDS: Record<string, string> = {
  shots: 'a screenshot', inbound: 'a file you sent', images: 'a picture Impulse made', files: 'a saved file', voice: 'a voice note',
  shared: 'a file shared with a trusted person', pages: 'a page’s picture', previews: 'a preview', exports: 'a copy of your data',
}
const KEY = /\b(?:r2:)?(shots|inbound|images|files|voice|shared|pages|previews|exports)\/[^\s"'<>(),]+/g
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SNAKE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g
const WEB = /https?:\/\/[^\s<>"')]+/g

/**
 * Working text Impulse wrote for itself (a task's notes and result, a reminder's instructions, a question, a note,
 * a day of the timeline), made fit for the person to read: a stored file's key becomes the file's name in the
 * export when it is there (`named`), or plain words by its folder; an id outside a web address is dropped; a tool's
 * name becomes plain words, and one in brackets is dropped. Web addresses are left as they are.
 */
export function working(text: string, named: (key: string) => string | undefined = () => undefined): string {
  const keep: string[] = []
  // Web addresses are set aside first, so nothing inside one is touched.
  let s = text.replace(WEB, (url) => `\u0000${keep.push(url) - 1}\u0000`)
  s = s.replace(KEY, (key, folder: string) => {
    const k = key.replace(/^r2:/, '').replace(/[.;:]+$/, '')
    return named(k) ?? FOLDER_WORDS[folder] ?? 'a file'
  })
  s = s.replace(UUID, '')
  s = s.replace(new RegExp(`\\s*\\(\\s*${SNAKE.source}\\s*\\)`, 'g'), '')
  s = s.replace(SNAKE, (name) => TOOL_WORDS[name] ?? 'a step')
  return s
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,])/g, '$1')
    .replace(/[ \t]+$/gm, '')
    .replace(/\u0000(\d+)\u0000/g, (_a, i: string) => keep[Number(i)]!)
}

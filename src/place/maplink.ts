// Places written as words: a map link that names a point, a location card (iMessage's .loc.vcf), and what the
// iPhone arrive and leave automation on the /shortcut page sends ("Arrived 18.5363,73.8940"). No network and no
// database, so the channel adapters can use it as they read a webhook.

export interface PlaceInWords {
  lat: number
  lon: number
  label?: string
  /** Sent by the phone on its own: an arrive or leave automation, or a reading that only records where it is. */
  auto?: 'arrive' | 'leave' | 'update'
}

const onEarth = (lat: number, lon: number) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)

/**
 * "12.97,77.59" (a space after the comma is fine) as a point, if it is one on Earth. Also "12,97,77,59": an iPhone
 * set to a language that writes a decimal comma writes the numbers in its Shortcuts that way.
 */
function pair(s: string | null | undefined): { lat: number; lon: number } | undefined {
  const t = (s ?? '').trim()
  const m = t.match(/^(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)$/) ?? t.match(/^(-?\d{1,2},\d+),\s*(-?\d{1,3},\d+)$/)
  if (!m) return undefined
  const lat = Number(m[1]!.replace(',', '.'))
  const lon = Number(m[2]!.replace(',', '.'))
  return onEarth(lat, lon) ? { lat, lon } : undefined
}

/**
 * The point an Apple Maps or Google Maps link names by its coordinates, with the place's name when the link
 * carries one. A link that names only an address, or a short link, has no point to read: undefined.
 */
export function placeInLink(link: string): PlaceInWords | undefined {
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`)
  } catch {
    return undefined
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  const apple = host === 'maps.apple.com' || host === 'maps.apple'
  const google = host === 'maps.google.com' || ((host === 'google.com' || /^google\.[a-z.]+$/.test(host)) && u.pathname.startsWith('/maps'))
  if (!apple && !google) return undefined
  const q = u.searchParams.get('q') ?? u.searchParams.get('query')
  const at = pair(u.searchParams.get('ll')) ?? pair(q) ?? pair(u.searchParams.get('sll')) ?? (google ? pair(u.pathname.match(/@(-?[\d.]+,-?[\d.]+)/)?.[1]) : undefined)
  if (!at) return undefined
  const label = q && !pair(q) ? q.trim() : undefined
  return { ...at, ...(label ? { label } : {}) }
}

const MOVES: Record<string, PlaceInWords['auto']> = { arrived: 'arrive', left: 'leave', parked: 'update' }

/**
 * A message that is nothing but a place: one map link, or a word from the arrive and leave automation followed by
 * the latitude and longitude. Anything with other words in it is a message, not a place: undefined.
 */
export function placeInText(text: string): PlaceInWords | undefined {
  const s = text.trim()
  const said = s.match(/^(arrived|left|parked)\s+(\S.*)$/i)
  if (said) {
    const at = pair(said[2]) ?? placeInLink(said[2]!.trim())
    const word = said[1]!.toLowerCase()
    return at && !/\s/.test(said[2]!.replace(/,\s+/, ',').trim()) ? { lat: at.lat, lon: at.lon, label: word[0]!.toUpperCase() + word.slice(1), auto: MOVES[word] } : undefined
  }
  if (/\s/.test(s)) return undefined
  return placeInLink(s)
}

/** The place in a location card (.loc.vcf): its map link, which escapes the comma between the coordinates. */
export function placeInCard(vcf: string): PlaceInWords | undefined {
  const lines = vcf.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  const url = lines.map((l) => l.match(/^(?:[\w-]+\.)?URL[^:]*:(.+)$/i)?.[1]).find(Boolean)
  const at = url ? placeInLink(url.replace(/\\,/g, ',').replace(/\\;/g, ';').trim()) : undefined
  if (!at) return undefined
  const name = lines.map((l) => l.match(/^FN[^:]*:(.+)$/i)?.[1]?.trim()).find(Boolean)
  // iMessage names the card "Current Location" when it is simply where they are: that is no name for a place.
  const label = name && !/^current location$/i.test(name) ? name : at.label && !pair(at.label) ? at.label : undefined
  return { lat: at.lat, lon: at.lon, ...(label ? { label } : {}) }
}

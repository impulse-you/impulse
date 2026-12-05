// What a hotel guide keeps from a listing's own page: its main picture and where it is. Page reads give the
// task neither (an outline names pictures but not their addresses, and hotel sites serve WebP, which
// lightJpeg cannot read), so the picture is taken as a screenshot of the largest one on screen, always a PNG,
// and the place is read from the page's own data. Nothing of it goes to the model.
import { randomBytes } from 'node:crypto'
import type { Page } from 'playwright-core'
import type { BrowserSession } from './browser.ts'
import { lightJpeg } from '../pages/pages.ts'
import { getObject, putObject } from '../storage/r2.ts'

/** What was kept from one listing, under shots/<person>/listing-<id>.json. */
export interface Listing {
  url: string
  /** The listing's picture, as a light JPEG (shots/<person>/listing-<id>.jpg). */
  photo?: string
  lat?: number
  lon?: number
}

/** A listing's id as capture_listing gives it: 10 hex characters. */
export const LISTING_ID = /^[0-9a-f]{10}$/
const recordKey = (userId: string, id: string) => `shots/${userId}/listing-${id}.json`

/**
 * The largest picture in view (at least 200 by 120), and the place from the page's own data: JSON-LD's geo,
 * a map tag, Booking.com's map link, or a maps address with the point in it. Runs in the page.
 */
async function lookAt(page: Page): Promise<{ box?: { x: number; y: number; width: number; height: number }; lat?: number; lon?: number }> {
  return page.evaluate(() => {
    const ok = (lat: number, lon: number) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)
    const points: Array<[number, number]> = []
    const walk = (v: unknown, depth = 0): void => {
      if (!v || typeof v !== 'object' || depth > 12) return
      if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1))
      const o = v as Record<string, unknown>
      const g = o.geo as Record<string, unknown> | undefined
      if (g && g.latitude !== undefined && g.longitude !== undefined) points.push([Number(g.latitude), Number(g.longitude)])
      for (const k of Object.keys(o)) walk(o[k], depth + 1)
    }
    for (const s of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
      try {
        walk(JSON.parse(s.textContent ?? ''))
      } catch {
        /* a broken block is skipped */
      }
    }
    const meta = (n: string) => document.querySelector(`meta[property="${n}"],meta[name="${n}"]`)?.getAttribute('content')
    const tagLat = meta('place:location:latitude') ?? meta('og:latitude')
    const tagLon = meta('place:location:longitude') ?? meta('og:longitude')
    if (tagLat && tagLon) points.push([Number(tagLat), Number(tagLon)])
    const atlas = document.querySelector('[data-atlas-latlng]')?.getAttribute('data-atlas-latlng')?.split(',')
    if (atlas?.length === 2) points.push([Number(atlas[0]), Number(atlas[1])])
    for (const [a, b] of [['data-lat', 'data-lng'], ['data-latitude', 'data-longitude']] as const) {
      const el = document.querySelector(`[${a}][${b}]`)
      if (el) points.push([Number(el.getAttribute(a)), Number(el.getAttribute(b))])
    }
    for (const el of Array.from(document.querySelectorAll('a[href*="map"],iframe[src*="map"],img[src*="map"]'))) {
      const u = decodeURIComponent(el.getAttribute('href') ?? el.getAttribute('src') ?? '')
      const m = /[?&](?:q|ll|center|query|destination|daddr)=(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/.exec(u) ?? /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/.exec(u)
      if (m) points.push([Number(m[1]), Number(m[2])])
    }
    const place = points.find(([lat, lon]) => ok(lat, lon))
    let box: { x: number; y: number; width: number; height: number } | undefined
    let most = 0
    for (const el of Array.from(document.querySelectorAll('img,picture,video,[style*="background-image"]'))) {
      if (el instanceof HTMLImageElement && !(el.complete && el.naturalWidth > 100)) continue
      const style = getComputedStyle(el)
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.5) continue
      const r = el.getBoundingClientRect()
      const x = Math.max(0, r.left), y = Math.max(0, r.top)
      const width = Math.min(innerWidth, r.right) - x, height = Math.min(innerHeight, r.bottom) - y
      if (width < 200 || height < 120 || width * height <= most) continue
      most = width * height
      box = { x: Math.round(x), y: Math.round(y), width: Math.floor(width), height: Math.floor(height) }
    }
    return { ...(box ? { box } : {}), ...(place ? { lat: place[0], lon: place[1] } : {}) }
  })
}

/** Keeps what a listing's page shows of it, and says so in words: no picture goes to the model. */
export async function captureListing(userId: string, session: BrowserSession): Promise<string> {
  const page = await session.page()
  let seen = await lookAt(page)
  // A gallery is at the top of a listing: if the task has scrolled past it, look there once.
  if (!seen.box) {
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {})
    await page.waitForTimeout(400)
    seen = { ...seen, ...(await lookAt(page)) }
  }
  const id = randomBytes(5).toString('hex')
  const record: Listing = { url: page.url(), ...(seen.lat !== undefined && seen.lon !== undefined ? { lat: Number(seen.lat.toFixed(6)), lon: Number(seen.lon.toFixed(6)) } : {}) }
  if (seen.box) {
    const png = await page.screenshot({ clip: seen.box, mask: session.secretFields, timeout: 20_000 })
    record.photo = `shots/${userId}/listing-${id}.jpg`
    await putObject(record.photo, lightJpeg(png, 900), 'image/jpeg')
  }
  await putObject(recordKey(userId, id), JSON.stringify(record), 'application/json')
  const place = record.lat !== undefined ? 'its place on the map (from the page itself)' : 'no place on the map (the guide looks it up by name)'
  return `Listing ${id}: ${record.photo ? 'its picture' : 'no picture (none large enough on screen)'} and ${place} are kept for the guide. Give make_guide listing "${id}" for this stay.`
}

/** A listing this person's task captured, or nothing. */
export async function listingOf(userId: string, id: string): Promise<Listing | undefined> {
  if (!LISTING_ID.test(id)) return undefined
  const o = await getObject(recordKey(userId, id)).catch(() => undefined)
  return o ? (JSON.parse(new TextDecoder().decode(o.data)) as Listing) : undefined
}

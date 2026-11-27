// Recognising the browser that asks for sign-in codes.
//
// Limits by network have to be loose, because phone networks put thousands of real people behind one
// address. A limit on one browser can be strict: a person signs in with their own number, perhaps mistypes
// it once, perhaps helps someone else. A script that loops through numbers from one browser is nothing like
// that. So the sign-in page is handed a signed cookie, and the code limits count against it.
//
// A script can throw the cookie away and fetch a new one each time. That is why browsers without a cookie
// get almost no codes, and why a network is only handed so many new cookies an hour. What is left to a
// script is to behave like a great many separate, slow, real browsers, on many networks, with the human
// check solved each time, and with codes that actually get entered. The other breakers are for that.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { config } from '../config.ts'

export const DEVICE_COOKIE = 'imp_d'
const YEAR_S = 365 * 24 * 3600

const sign = (body: string) => createHmac('sha256', config.sessionSecret ?? '').update(`device:${body}`).digest('base64url').slice(0, 32)

/** A new device cookie value: a random id and when it was issued, signed. Undefined when nothing can sign it. */
export function newDevice(now = Date.now()): string | undefined {
  if (!config.sessionSecret) return undefined
  const body = `${randomBytes(12).toString('base64url')}.${Math.floor(now / 1000)}`
  return `${body}.${sign(body)}`
}

/** The device a cookie value names and how long ago it was issued, if the value is one of ours. */
export function readDevice(value: string | undefined, now = Date.now()): { id: string; ageMs: number } | undefined {
  if (!value || !config.sessionSecret) return undefined
  const [id, at, sig] = value.split('.')
  if (!id || !at || !sig || !/^\d+$/.test(at)) return undefined
  const want = sign(`${id}.${at}`)
  if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return undefined
  const ageMs = now - Number(at) * 1000
  if (ageMs < -60_000 || ageMs > YEAR_S * 1000) return undefined
  return { id, ageMs }
}

export const deviceCookie = (value: string) => `${DEVICE_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${YEAR_S}`

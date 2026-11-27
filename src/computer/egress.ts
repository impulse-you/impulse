// Each user's sandboxes leave the internet from an address in the user's own
// country, through Decodo's residential proxy (EGRESS_PROXY_URL). The country
// and a sticky session are chosen by the username.
//
// A residential address is a real household's connection, so it can drop or
// slow down at any time. An address is therefore held only for a short while
// (IMPULSE_EGRESS_MINUTES, 30 by default): long enough that one step (send a
// code, enter it) happens from one address, short enough that a bad address
// soon gives way to another. Sign-ins do not depend on it: they live in the
// browser's cookies, which are kept. A task can also ask for a fresh address
// at once when a site keeps failing (`fresh`).
import { parsePhoneNumberFromString } from 'libphonenumber-js'
import { config } from '../config.ts'
import type { EgressProxy } from './e2b.ts'

/**
 * The country a person's sandboxes go online from by default: the one on their account, else the one their
 * phone number belongs to, else the US.
 */
export function homeCountry(u: { country?: string | null; phone?: string | null } | undefined): string {
  const own = u?.country?.trim().toUpperCase()
  if (own && /^[A-Z]{2}$/.test(own)) return own === 'UK' ? 'GB' : own
  const byPhone = u?.phone ? parsePhoneNumberFromString(u.phone)?.country : undefined
  // The Channel Islands and the Isle of Man share the UK's code and its websites.
  return byPhone ? (['GG', 'JE', 'IM'].includes(byPhone) ? 'GB' : byPhone) : 'US'
}

export function proxyFor(userId: string, country: string | null | undefined, base = config.egressProxy, fresh = ''): EgressProxy | undefined {
  if (!base) return undefined
  const u = new URL(base)
  const session = userId.replace(/[^A-Za-z0-9]/g, '').slice(0, 24) + fresh.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)
  const minutes = Math.min(1440, Math.max(1, Number(process.env.IMPULSE_EGRESS_MINUTES ?? 30)))
  const cc = (country ?? 'us').toLowerCase().replace(/^uk$/, 'gb')
  return {
    address: `${u.hostname}:${u.port || '7000'}`,
    username: `${decodeURIComponent(u.username)}-country-${cc}-session-${session}-sessionduration-${minutes}`,
    password: decodeURIComponent(u.password),
  }
}

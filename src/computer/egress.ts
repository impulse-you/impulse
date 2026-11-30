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

/**
 * The home networks a country's addresses are drawn from, by network number (ASN), where that is set. A
 * country's whole pool includes small and state-run networks that some sites turn away whatever the browser
 * does (MakeMyTrip refused both browsers tried on BSNL, 2026-11-30), so in India addresses come from its two
 * largest home networks, Jio (55836) and Airtel (24560), which were served. Other countries use their whole
 * pool. IMPULSE_EGRESS_NETWORKS overrides it ("IN:55836,24560;GB:2856"); empty turns it off.
 */
export function homeNetworks(): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  for (const part of (process.env.IMPULSE_EGRESS_NETWORKS ?? 'IN:55836,24560').split(';')) {
    const [cc, list] = part.split(':')
    const nets = (list ?? '').split(',').map((n) => Number(n.trim())).filter((n) => Number.isInteger(n) && n > 0)
    if (cc && /^[A-Za-z]{2}$/.test(cc.trim()) && nets.length) out[cc.trim().toUpperCase()] = nets
  }
  return out
}

/** The country a network belongs to, for the networks named in homeNetworks. */
export function countryOfNetwork(asn: number): string | undefined {
  return Object.entries(homeNetworks()).find(([, nets]) => nets.includes(asn))?.[0]
}

/**
 * `anyNetwork`: draw from the country's whole pool even where home networks are set. Used when addresses on
 * those networks keep failing, so a problem with one network never leaves a person with no address at all.
 */
export function proxyFor(userId: string, country: string | null | undefined, base = config.egressProxy, fresh = '', anyNetwork = false): EgressProxy | undefined {
  if (!base) return undefined
  const u = new URL(base)
  const session = userId.replace(/[^A-Za-z0-9]/g, '').slice(0, 24) + fresh.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)
  const minutes = Math.min(1440, Math.max(1, Number(process.env.IMPULSE_EGRESS_MINUTES ?? 30)))
  const cc = (country ?? 'us').toLowerCase().replace(/^uk$/, 'gb')
  const nets = anyNetwork ? [] : (homeNetworks()[cc.toUpperCase()] ?? [])
  // The same session name always lands on the same network; a fresh one may land on the other.
  const net = nets.length ? nets[[...session].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % nets.length] : undefined
  // The provider takes a network or a country, not both (asked for both, it ignores the network).
  return {
    address: `${u.hostname}:${u.port || '7000'}`,
    username: `${decodeURIComponent(u.username)}-${net ? `asn-${net}` : `country-${cc}`}-session-${session}-sessionduration-${minutes}`,
    password: decodeURIComponent(u.password),
  }
}

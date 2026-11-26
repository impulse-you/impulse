// Each user's sandboxes leave the internet from an address in the user's own
// country, through Decodo's residential proxy (EGRESS_PROXY_URL). The country
// and a sticky session are chosen by the username, so a user keeps one
// address for a day: sites log users out when a session's address jumps.
import { config } from '../config.ts'
import type { EgressProxy } from './e2b.ts'

export function proxyFor(userId: string, country: string | null | undefined, base = config.egressProxy): EgressProxy | undefined {
  if (!base) return undefined
  const u = new URL(base)
  const session = userId.replace(/[^A-Za-z0-9]/g, '').slice(0, 24)
  const cc = (country ?? 'us').toLowerCase()
  return {
    address: `${u.hostname}:${u.port || '7000'}`,
    username: `${decodeURIComponent(u.username)}-country-${cc}-session-${session}-sessionduration-1440`,
    password: decodeURIComponent(u.password),
  }
}

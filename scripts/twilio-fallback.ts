// Sets Twilio's SMS fallback URL to the same route as the SMS URL, so a text whose webhook got a 500 (the database
// blinked, a deploy) is sent again instead of lost: Twilio requests the fallback URL once after a failed request, and
// does not retry without one. The route checks Twilio's signature over its own public address, which is the address
// Twilio signs the fallback request for, so the same address must be used for both (smsWebhookUrl).
//
// It sets the phone number's SmsFallbackUrl, and, when the number is in a Messaging Service that answers its texts
// itself (UseInboundWebhookOnNumber off), that service's FallbackUrl too, since then the number's own URLs are not
// used. It changes only what differs, so running it again changes nothing. It prints what it would change and
// changes it only with --apply. The account's token is used, never printed.
//
// Usage: node --env-file=.env scripts/twilio-fallback.ts [--apply] [--number +1...] [--service MG...]
//   --number   the messaging number, by default TWILIO_FROM_NUMBER (config.twilio.from)
//   --service  a Messaging Service to check, else every service the number is in is found
import { smsWebhookUrl } from '../src/gateway/adapters/twilio.ts'
import { timed } from '../src/http.ts'

export interface Change {
  /** What is changed: the number or a Messaging Service, by its sid. */
  target: 'number' | 'service'
  sid: string
  /** The fields to set, as Twilio's update takes them. */
  set: Record<string, string>
  /** The fields as they were, for the printout. */
  was: Record<string, string | null>
}

export interface Plan {
  url: string
  changes: Change[]
  /** Things worth knowing that the script does not change. */
  notes: string[]
}

interface Options {
  sid: string
  token: string
  number: string
  publicUrl: string
  service?: string
  fetch?: typeof fetch
}

const API = 'https://api.twilio.com/2010-04-01'
const MESSAGING = 'https://messaging.twilio.com/v1'

function client(o: Options) {
  const f = timed('twilio', o.fetch)
  const auth = `Basic ${Buffer.from(`${o.sid}:${o.token}`).toString('base64')}`
  const call = async (method: 'GET' | 'POST', url: string, form?: Record<string, string>) => {
    const r = await f(url, { method, headers: { authorization: auth, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, ...(form ? { body: new URLSearchParams(form).toString() } : {}) })
    if (!r.ok) throw new Error(`Twilio ${method} ${new URL(url).pathname} ${r.status}: ${(await r.text()).slice(0, 200)}`)
    return (await r.json()) as Record<string, any>
  }
  /** Every item of a Messaging API list, page after page. */
  const all = async (url: string, key: string) => {
    const out: Array<Record<string, any>> = []
    for (let next: string | null = url; next; ) {
      const page: Record<string, any> = await call('GET', next)
      out.push(...((page[key] as Array<Record<string, any>> | undefined) ?? []))
      next = page.meta?.next_page_url ?? null
    }
    return out
  }
  return { call, all }
}

/** What has to change for texts to the number to be sent again on a failure. Reads only. */
export async function plan(o: Options): Promise<Plan> {
  const { call, all } = client(o)
  const url = smsWebhookUrl(o.publicUrl)
  const changes: Change[] = []
  const notes: string[] = []
  const found = await call('GET', `${API}/Accounts/${o.sid}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(o.number)}`)
  const n = (found.incoming_phone_numbers as Array<Record<string, any>> | undefined)?.[0]
  if (!n) throw new Error(`no number ${o.number} on this Twilio account`)
  if (n.sms_url !== url) notes.push(`The number's SMS URL is ${n.sms_url || 'not set'}, not ${url}.`)
  if (n.sms_fallback_url !== url || n.sms_fallback_method !== 'POST') {
    changes.push({ target: 'number', sid: n.sid, set: { SmsFallbackUrl: url, SmsFallbackMethod: 'POST' }, was: { SmsFallbackUrl: n.sms_fallback_url || null, SmsFallbackMethod: n.sms_fallback_method || null } })
  }
  const services = o.service ? [await call('GET', `${MESSAGING}/Services/${o.service}`)] : await all(`${MESSAGING}/Services?PageSize=50`, 'services')
  for (const s of services) {
    // A service named on the command line is checked whatever its numbers; otherwise only one the number is in.
    if (!o.service && !(await all(`${MESSAGING}/Services/${s.sid}/PhoneNumbers?PageSize=50`, 'phone_numbers')).some((p) => p.phone_number === n.phone_number)) continue
    if (s.use_inbound_webhook_on_number) {
      notes.push(`Messaging Service ${s.sid} uses the number's own URLs, so the number's fallback is the one that counts.`)
      continue
    }
    if (s.inbound_request_url !== url) notes.push(`Messaging Service ${s.sid} sends texts to ${s.inbound_request_url || 'nowhere'}, not ${url}.`)
    if (s.fallback_url !== url || s.fallback_method !== 'POST') {
      changes.push({ target: 'service', sid: s.sid, set: { FallbackUrl: url, FallbackMethod: 'POST' }, was: { FallbackUrl: s.fallback_url || null, FallbackMethod: s.fallback_method || null } })
    }
  }
  return { url, changes, notes }
}

/** Makes the changes a plan lists. */
export async function apply(o: Options, p: Plan): Promise<void> {
  const { call } = client(o)
  for (const c of p.changes) {
    await call('POST', c.target === 'number' ? `${API}/Accounts/${o.sid}/IncomingPhoneNumbers/${c.sid}.json` : `${MESSAGING}/Services/${c.sid}`, c.set)
  }
}

/** The command line: --apply, --number and --service. */
export function args(argv: string[]): { apply: boolean; number?: string; service?: string } {
  const value = (flag: string) => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  return { apply: argv.includes('--apply'), number: value('--number'), service: value('--service') }
}

if (import.meta.main) {
  const { config } = await import('../src/config.ts')
  const a = args(process.argv.slice(2))
  const { sid, token, from } = config.twilio
  const number = a.number ?? from
  if (!sid || !token || !number) {
    console.error('Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER (or pass --number).')
    process.exit(1)
  }
  const o: Options = { sid, token, number, publicUrl: config.publicUrl, ...(a.service ? { service: a.service } : {}) }
  const p = await plan(o)
  console.log(`Fallback URL for ${number}: ${p.url}`)
  for (const note of p.notes) console.log(`  note    ${note}`)
  for (const c of p.changes) console.log(`  ${a.apply ? 'set' : 'would set'}  ${c.target} ${c.sid}: ${Object.entries(c.set).map(([k, v]) => `${k} ${c.was[k] ?? 'unset'} -> ${v}`).join(', ')}`)
  if (!p.changes.length) console.log('  Already set. Nothing to change.')
  else if (a.apply) {
    await apply(o, p)
    console.log('Done.')
  } else console.log('Dry run, nothing was changed. Run again with --apply to set it.')
}

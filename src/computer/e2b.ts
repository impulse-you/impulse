// A user's machines on E2B.
//
// Each user has up to two long-lived sandboxes, found by metadata:
//   computer  files, code, documents (template impulse-computer)
//   browser   headed Chrome holding the user's logins (template impulse-browser)
//
// Both auto-pause on timeout with memory kept, so the next task resumes with
// Chrome still logged in. Parallel browsing uses forks of the browser sandbox:
// a fork starts with the same logins and is thrown away when its lease ends,
// so only the primary ever saves new ones.
//
// A paused snapshot is not the only copy of a user's logins. The primary's
// Chrome profile is exported to a ProfileStore on release (at most once per
// `profileEveryMs`), and restored when a browser sandbox has to be made fresh:
// the old one was lost, or a new template version is rolled out. A snapshot
// that cannot resume with memory is cold-booted from its disk, which still
// holds the profile, and Chrome is started again.
import { randomUUID } from 'node:crypto'
import { countryOfNetwork } from './egress.ts'
import { REPLICA } from '../replica.ts'
import { createHash } from 'node:crypto'
import { Sandbox } from 'e2b'
import { CDP_WAIT_MS, type CdpEndpoint, resolveCdp } from './cdp.ts'
import { chromium } from 'playwright-core'

export const DEVTOOLS_PORT = 9222
export const MAX_BROWSER_LEASES = 5
// Both live in the browser template, which also sets the profile's path.
const START_SCRIPT = '/usr/local/bin/impulse-browser-start'
const PROFILE_SCRIPT = '/usr/local/bin/impulse-profile'
const ARCHIVE = '/tmp/impulse-profile.tgz'
// Chrome writes cookies to disk only every ~30 s, so a profile copied soon
// after a sign-in can miss it. Each export also saves the live cookies, read
// over DevTools, into the profile; a restore writes them back into Chrome.
const PROFILE_DIR = '/home/user/.config/impulse/chrome'
const COOKIE_FILE = `${PROFILE_DIR}/impulse-cookies.json`

/**
 * Chrome policy that keeps all of the browser's traffic on the person's proxy. The proxy carries TCP only:
 * without this, Chrome moves a site to HTTP/3 (QUIC, over UDP) after the first visit, and WebRTC sends UDP
 * too, and both then leave from the sandbox's own data-centre address in the US. A site then sees the same
 * browser hop between an Indian home connection and a US data centre, which fraud checks treat as an attack
 * (Zepto's login failed with "Something went wrong").
 *
 * Name lookups are part of that traffic. The sandbox's own resolver sits in a US data centre, so a site
 * with servers in many countries was looked up as if from the US, and the browser then reached its US
 * servers from an Indian home address. MakeMyTrip answers that with a blank page saying "200-OK" (3 of 3
 * loads; the same browser sent to the servers India is given was served 3 of 3, checked by hand
 * 2026-11-30). With DNS over HTTPS the lookups go out through the proxy like everything else, so each site
 * is looked up from the country the browser is in, and follows it when the browser moves. Two providers,
 * and no falling back to the sandbox's resolver, which would quietly bring the US answers back.
 */
export const CHROME_POLICY = JSON.stringify({
  QuicAllowed: false,
  WebRtcIPHandlingPolicy: 'disable_non_proxied_udp',
  DnsOverHttpsMode: 'secure',
  DnsOverHttpsTemplates: 'https://dns.google/dns-query{?dns} https://cloudflare-dns.com/dns-query{?dns}',
})
const POLICY_FILE = '/etc/opt/chrome/policies/managed/impulse.json'
/**
 * Asks three unrelated sites, at once, whether the sandbox can reach the internet, and two of them where it
 * appears to be. Prints each curl's exit code, then the two answers. Bounded at about seven seconds.
 */
const EXIT_CHECK = [
  'cd /tmp && rm -f .ex1 .ex2 .ex1c .ex2c .ex3c',
  '(curl -s -m 7 https://ipinfo.io/json > .ex1 2>/dev/null; echo $? > .ex1c) & (curl -s -m 7 https://ip.decodo.com/json > .ex2 2>/dev/null; echo $? > .ex2c) & (curl -s -m 7 -o /dev/null https://www.gstatic.com/generate_204 2>/dev/null; echo $? > .ex3c) & wait',
  'echo "codes $(cat .ex1c .ex2c .ex3c | tr "\\n" " ")"; echo "@@"; cat .ex1; echo; echo "@@"; cat .ex2; true',
].join('; ')

/** Where a sandbox goes online from, as far as could be told. */
export interface Exit {
  /** False only when none of the three sites could be reached: the address is dead. */
  alive: boolean
  country?: string
  timeZone?: string
  ip?: string
}

/** Reads EXIT_CHECK's output. */
export function parseExit(stdout: string): Exit {
  const [head = '', a = '', b = ''] = stdout.split('@@')
  const codes = (head.match(/codes\s+([\d\s]*)/)?.[1] ?? '').trim().split(/\s+/).filter(Boolean)
  // Dead only on evidence: all three sites were tried and none answered. Anything less says nothing.
  const alive = !(codes.length >= 3 && codes.every((c) => c !== '0'))
  const json = (t: string) => { try { return JSON.parse(t) as Record<string, any> } catch { return undefined } }
  const one = json(a)
  const two = json(b)
  const country = [one?.country, two?.country?.code].find((c) => typeof c === 'string' && /^[A-Za-z]{2}$/.test(c))?.toUpperCase()
  const timeZone = [one?.timezone, two?.city?.time_zone].find((z) => typeof z === 'string' && z.includes('/'))
  const ip = [one?.ip, two?.proxy?.ip].find((i) => typeof i === 'string')
  return { alive, ...(country ? { country } : {}), ...(timeZone ? { timeZone } : {}), ...(ip ? { ip } : {}) }
}

/** The country a proxy username asks for ("…-country-in-…", or a home network of that country: "…-asn-55836-…"), as two capital letters. */
export const countryOfProxy = (username: string | undefined): string | undefined => {
  const cc = username?.match(/-country-([a-z]{2})-/i)?.[1]?.toUpperCase()
  if (cc) return cc
  const asn = username?.match(/-asn-(\d+)-/)?.[1]
  return asn ? countryOfNetwork(Number(asn)) : undefined
}

/**
 * A country as the two-letter code the proxy takes, or undefined if it is not one. "UK" is accepted for GB.
 * A code the proxy does not know leaves the sandbox with no internet at all, so nothing unchecked goes to it.
 */
export function countryCode(input: string | null | undefined): string | undefined {
  const c = String(input ?? '').trim().toUpperCase()
  const code = c === 'UK' ? 'GB' : c
  if (!/^[A-Z]{2}$/.test(code)) return undefined
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }).of(code)
    return name && name !== 'Unknown Region' ? code : undefined
  } catch {
    return undefined
  }
}

/** What moving a browser to another address came to. */
export interface Move {
  moved: boolean
  /** Where the browser goes online from now (two letters), when known. */
  country?: string
  /** Why it did not move, for the person reading the task's notes. */
  why?: string
}

const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error(`${what} took longer than ${ms / 1000} s`)), ms).unref())])

// Restarts Chrome on the same profile (its start loop brings it back): open connections end with it.
const RESTART_CHROME = `pkill -TERM -f -- '[-]-user-data-dir=${PROFILE_DIR}'; true`
// Puts the policy in place if it is missing or different, and then restarts Chrome (its start loop brings it
// back on the same profile) so it takes effect. The [-] keeps pkill from matching this shell's own command line.
const POLICY_CMD = `f=${POLICY_FILE}; p='${CHROME_POLICY}'; if [ "$(cat "$f" 2>/dev/null)" != "$p" ]; then mkdir -p "$(dirname "$f")" && printf '%s' "$p" > "$f" && pkill -TERM -f -- '[-]-user-data-dir=${PROFILE_DIR}'; echo restarted; fi`

/** Reads and writes the live cookies of the Chrome behind a DevTools endpoint. */
export interface CookieJar {
  read(cdp: CdpEndpoint): Promise<unknown[]>
  write(cdp: CdpEndpoint, cookies: unknown[]): Promise<void>
}

export const devtoolsCookies: CookieJar = {
  async read(cdp) {
    const b = await chromium.connectOverCDP(cdp.wsEndpoint, { headers: cdp.headers })
    try {
      return await b.contexts()[0]!.cookies()
    } finally {
      await b.close()
    }
  },
  async write(cdp, cookies) {
    if (!cookies.length) return
    const b = await chromium.connectOverCDP(cdp.wsEndpoint, { headers: cdp.headers })
    try {
      await b.contexts()[0]!.addCookies(cookies as Parameters<ReturnType<typeof b.contexts>[0]['addCookies']>[0])
    } finally {
      await b.close()
    }
  },
}
const UNRESPONSIVE = 'sandbox_snapshot_guest_agent_unresponsive'

/**
 * Whether E2B refused to resume a snapshot with its memory. The SDK (2.64.0) puts the server's code on the error's
 * class, GuestUnresponsiveError, and passes on the server's own message, which need not hold the code. The message
 * is checked as well, because the server's wording has not been seen.
 */
const unresumable = (err: unknown): boolean => err instanceof Error && (err.name === 'GuestUnresponsiveError' || err.message.includes(UNRESPONSIVE))

export type MachineKind = 'computer' | 'browser'
export interface EgressProxy {
  address: string
  username?: string
  password?: string
}

type RunResult = { stdout: string; stderr: string; exitCode: number }

/** What this module needs from a sandbox. The E2B `Sandbox` satisfies it. */
export interface SandboxLike {
  readonly sandboxId: string
  readonly trafficAccessToken?: string
  getHost(port: number): string
  pause(): Promise<boolean>
  kill(): Promise<boolean>
  setTimeout(timeoutMs: number): Promise<void>
  commands: { run(cmd: string, opts?: { user?: string; timeoutMs?: number; background?: boolean }): Promise<RunResult | unknown> }
  files: {
    read(path: string, opts: { format: 'bytes' }): Promise<Uint8Array>
    write(path: string, data: ArrayBuffer | Blob | string): Promise<unknown>
  }
}

export interface FoundSandbox {
  sandboxId: string
  /** E2B's flag for a snapshot that cannot be resumed with its memory. */
  envdUnresponsiveAtPause?: boolean
}

/** A sandbox as E2B lists it. */
export interface ListedSandbox {
  sandboxId: string
  metadata: Record<string, string>
  state: 'running' | 'paused'
  startedAt: Date
}

/** How many listed sandboxes the sweep asks the database about at once. */
const SWEEP_PART = 1000

/** The E2B calls this module makes, so tests can stand in for the service. */
export interface SandboxApi {
  create(template: string, opts: Record<string, unknown>): Promise<SandboxLike>
  connect(sandboxId: string, opts: Record<string, unknown>): Promise<SandboxLike>
  find(metadata: Record<string, string>): Promise<FoundSandbox[]>
  fork(sandboxId: string, opts: Record<string, unknown>): Promise<Array<SandboxLike | Error>>
  /** Replaces a running sandbox's outgoing proxy, with no restart. */
  setProxy(sandboxId: string, proxy: EgressProxy): Promise<void>
  /** The username of the proxy a sandbox goes online through now, if any. */
  proxyOf(sandboxId: string): Promise<string | undefined>
  /** Every running or paused sandbox with this metadata, all pages of it; it throws rather than give part. */
  list(metadata: Record<string, string>): Promise<ListedSandbox[]>
  /** The same listing a page at a time, for one too large to hold at once (every sandbox of every person). */
  pages(metadata: Record<string, string>): AsyncIterable<ListedSandbox[]>
  /** Kills a sandbox. False when E2B had no such sandbox (already gone); a failure throws. */
  kill(sandboxId: string): Promise<boolean>
}

/**
 * What the backend remembers about sandboxes between processes. Production
 * backs this with the database.
 *
 * - The traffic token is handed out at create; a later connect need not
 *   return it again.
 * - The primary's id is pinned, because a fork may carry the same metadata
 *   and a metadata search could otherwise return a fork.
 */
export interface SandboxRegistry {
  token(sandboxId: string): Promise<string | undefined>
  /** `userId` is the person a sandbox without a pinned row belongs to (a fork), so it is found when they go. */
  setToken(sandboxId: string, token: string, userId?: string): Promise<void>
  primary(userId: string, kind: MachineKind): Promise<string | undefined>
  setPrimary(userId: string, kind: MachineKind, sandboxId: string): Promise<void>
  /**
   * The person's own browser is used by one task at a time, across every copy of the app. `lease` takes it
   * for `holder` and says whether it got it: it does when nobody holds it, or when the holder has not renewed
   * for `staleMs` (its copy died). `renew` says the holder is still there; `unlease` lets go.
   */
  lease(userId: string, holder: string, staleMs: number): Promise<boolean>
  renew(userId: string, holder: string): Promise<void>
  unlease(userId: string, holder: string): Promise<void>
}

export class MemorySandboxRegistry implements SandboxRegistry {
  private readonly tokens = new Map<string, string>()
  private readonly primaries = new Map<string, string>()
  async token(id: string) {
    return this.tokens.get(id)
  }
  async setToken(id: string, token: string, _userId?: string) {
    this.tokens.set(id, token)
  }
  async primary(userId: string, kind: MachineKind) {
    return this.primaries.get(`${userId}\0${kind}`)
  }
  async setPrimary(userId: string, kind: MachineKind, id: string) {
    this.primaries.set(`${userId}\0${kind}`, id)
  }
  private readonly leases = new Map<string, { holder: string; at: number }>()
  async lease(userId: string, holder: string, staleMs: number) {
    const l = this.leases.get(userId)
    if (l && Date.now() - l.at < staleMs) return false
    this.leases.set(userId, { holder, at: Date.now() })
    return true
  }
  async renew(userId: string, holder: string) {
    const l = this.leases.get(userId)
    if (l?.holder === holder) l.at = Date.now()
  }
  async unlease(userId: string, holder: string) {
    if (this.leases.get(userId)?.holder === holder) this.leases.delete(userId)
  }
}

/** What the sweep (E2BMachines.sweep) needs to know about the people whose sandboxes E2B lists. */
export interface SweepFacts {
  /**
   * The people with these ids that this database knows; anyone else is left out. For each: whether their account
   * is live (not deleted), the sandboxes pinned as their primaries, and whether their browser is leased right now.
   */
  people(userIds: string[]): Promise<Map<string, { live: boolean; pinned: Array<{ id: string; kind: string | null }>; leased: boolean }>>
  /** Forgets a sandbox that was killed. */
  forget(sandboxId: string): Promise<void>
}

/** Durable copies of each user's Chrome profile. Production backs this with S3. */
export interface ProfileStore {
  get(userId: string): Promise<{ data: Uint8Array; savedAt: Date } | undefined>
  put(userId: string, data: Uint8Array, savedAt: Date): Promise<void>
  /** When the profile was last saved, without reading it (it is large, and sealed). */
  savedAt(userId: string): Promise<Date | undefined>
}

export class MemoryProfileStore implements ProfileStore {
  private readonly profiles = new Map<string, { data: Uint8Array; savedAt: Date }>()
  async get(userId: string) {
    return this.profiles.get(userId)
  }
  async put(userId: string, data: Uint8Array, savedAt: Date) {
    this.profiles.set(userId, { data, savedAt })
  }
  async savedAt(userId: string) {
    return this.profiles.get(userId)?.savedAt
  }
}

export interface E2BMachinesOptions {
  apiKey: string
  templates?: { computer: string; browser: string }
  /** How long a sandbox stays up after its last use before auto-pausing. */
  idleMs?: number
  /** How often a held lease pushes the auto-pause back. */
  keepAliveMs?: number
  /** Export the primary browser's profile on release if the last copy is older than this. */
  profileEveryMs?: number
  registry?: SandboxRegistry
  profiles?: ProfileStore
  api?: SandboxApi
  resolveCdp?: typeof resolveCdp
  now?: () => number
  /** Waits between polls; tests pass one that does not wait. */
  sleep?: (ms: number) => Promise<void>
  /** The SOCKS5 proxy a user's sandboxes leave through (an address in their country). */
  /**
   * The proxy a user's sandboxes leave through: from `country` (a two-letter code) when given, else from the
   * user's own country. `fresh` asks for a different address than before.
   */
  /** `anyNetwork`: from the country's whole pool, not only its home networks (see egress.ts). */
  egress?: (userId: string, fresh?: string, country?: string, anyNetwork?: boolean) => Promise<EgressProxy | undefined>
  /** Live cookie access over DevTools (replaced in tests). */
  cookies?: CookieJar
  /** Told when a person's sandbox cannot get online through any address (the proxy itself is failing). */
  offline?: (userId: string) => void
  /** Failures that must not fail the task but must be seen (a profile export). */
  warn?: (message: string, err: unknown) => void
}

export interface BrowserLease {
  sandboxId: string
  /** The primary keeps what it learns (new logins); a fork does not. */
  primary: boolean
  cdp: CdpEndpoint
  /** Where the browser goes online from now, and the person's own country (two letters), when known. */
  country?: string
  home?: string
  /**
   * Moves this browser to a different address, in `country` (two letters) or else where it is now. Chrome
   * restarts (sign-ins kept) and `cdp` changes, so callers must reconnect.
   */
  freshAddress(country?: string): Promise<Move>
  /** Checks that the address still works, replacing it if it is dead. True when it was replaced. */
  checkAddress(): Promise<boolean>
  /** True when the last check found no way online at all: nothing will load, on any site. */
  offline?(): boolean
  /** Looks up Chrome's DevTools address again, after Chrome restarted by itself (a crash). */
  refresh(): Promise<void>
  /** Ends the lease: exports and pauses the primary, or destroys a fork. Safe to call twice. */
  release(): Promise<void>
}

function e2bApi(apiKey: string): SandboxApi {
  return {
    create: (template, opts) => Sandbox.create(template, { apiKey, ...opts }) as Promise<SandboxLike>,
    connect: (id, opts) => Sandbox.connect(id, { apiKey, ...opts }) as Promise<SandboxLike>,
    async find(metadata) {
      // Oldest first: a primary is always older than its forks.
      const page = Sandbox.list({ apiKey, order: 'asc', query: { metadata, state: ['running', 'paused'] } })
      return page.nextItems()
    },
    fork: (id, opts) => Sandbox.fork(id, { apiKey, ...opts }) as Promise<Array<SandboxLike | Error>>,
    // The update replaces the sandbox's whole egress configuration; ours is only the proxy.
    setProxy: (id, proxy) => Sandbox.updateNetwork(id, { egressProxy: proxy }, { apiKey }),
    proxyOf: async (id) => ((await Sandbox.getInfo(id, { apiKey })) as { network?: { egressProxy?: { username?: string } } }).network?.egressProxy?.username,
    async list(metadata) {
      const pages = Sandbox.list({ apiKey, query: { metadata, state: ['running', 'paused'] } })
      const all: ListedSandbox[] = []
      // Every page or nothing: whoever acts on a listing must see all of it. A failed page throws.
      for (let n = 0; pages.hasNext; n++) {
        if (n === 100) throw new Error('the sandbox listing had more than 100 pages')
        for (const s of await pages.nextItems()) all.push({ sandboxId: s.sandboxId, metadata: s.metadata, state: s.state, startedAt: s.startedAt })
      }
      return all
    },
    async *pages(metadata) {
      const pages = Sandbox.list({ apiKey, query: { metadata, state: ['running', 'paused'] } })
      while (pages.hasNext) yield (await pages.nextItems()).map((s) => ({ sandboxId: s.sandboxId, metadata: s.metadata, state: s.state, startedAt: s.startedAt }))
    },
    kill: (id) => Sandbox.kill(id, { apiKey }),
  }
}

/**
 * An idempotency key for "make this user's sandbox of this kind, replacing
 * `previous`". Two processes racing to create the same replacement get one
 * sandbox. Replacing a sandbox that died inside the window gets a new key,
 * so the create is not answered with the dead sandbox. Keys must be
 * lowercase letters, digits and hyphens.
 */
export function createKey(userId: string, kind: MachineKind, now: number, previous = 'none', windowMs = 10 * 60_000): string {
  const h = createHash('sha256').update(`${userId}\0${kind}\0${previous}`).digest('hex').slice(0, 32)
  return `impulse-${kind}-${h}-${Math.floor(now / windowMs)}`
}

function isGone(err: unknown): boolean {
  return err instanceof Error && (err.name === 'SandboxNotFoundError' || err.name === 'NotFoundError' || /\bnot found\b|404/i.test(err.message))
}

export class E2BMachines {
  private readonly api: SandboxApi
  private readonly templates: { computer: string; browser: string }
  private readonly idleMs: number
  private readonly keepAliveMs: number
  private readonly profileEveryMs: number
  private readonly registry: SandboxRegistry
  private readonly profiles: ProfileStore
  private readonly resolve: typeof resolveCdp
  private readonly cookies: CookieJar
  private readonly egress: ((userId: string, fresh?: string, country?: string, anyNetwork?: boolean) => Promise<EgressProxy | undefined>) | undefined
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly warn: (message: string, err: unknown) => void
  /** Open fork leases per user, to hold the line at MAX_BROWSER_LEASES. */
  private readonly forks = new Map<string, number>()
  /** How many times each sandbox's address was replaced by a check. */
  private readonly moves = new Map<string, number>()
  /** Sandboxes whose last address check found no way online at all. */
  private readonly dead = new Set<string>()
  private readonly onOffline?: (userId: string) => void
  /** When each computer sandbox's address was last checked. */
  private readonly checkedAt = new Map<string, number>()
  /** The deadline this process last gave each sandbox a command ran on (see `run`). */
  private readonly deadlines = new Map<string, number>()
  /** One ensure in flight per user and kind within this process. */
  private readonly inflight = new Map<string, Promise<SandboxLike>>()

  constructor(opts: E2BMachinesOptions) {
    this.api = opts.api ?? e2bApi(opts.apiKey)
    this.templates = opts.templates ?? { computer: 'impulse-computer', browser: 'impulse-browser' }
    this.idleMs = opts.idleMs ?? 10 * 60_000
    this.keepAliveMs = opts.keepAliveMs ?? Math.min(60_000, Math.floor(this.idleMs / 3))
    this.profileEveryMs = opts.profileEveryMs ?? 6 * 60 * 60_000
    this.registry = opts.registry ?? new MemorySandboxRegistry()
    this.profiles = opts.profiles ?? new MemoryProfileStore()
    this.resolve = opts.resolveCdp ?? resolveCdp
    this.cookies = opts.cookies ?? devtoolsCookies
    this.egress = opts.egress
    this.onOffline = opts.offline
    this.now = opts.now ?? Date.now
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.warn = opts.warn ?? ((m, e) => console.warn(`[impulse:e2b] ${m}:`, e instanceof Error ? e.message : e))
  }

  /** The user's sandbox of this kind, running: resumed if paused, created if absent. */
  ensure(userId: string, kind: MachineKind): Promise<SandboxLike> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) return Promise.reject(new Error(`bad user id ${JSON.stringify(userId)}`))
    const key = `${userId}\0${kind}`
    const running = this.inflight.get(key)
    if (running) return running
    const p = this.ensureNow(userId, kind).finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }

  private async ensureNow(userId: string, kind: MachineKind): Promise<SandboxLike> {
    const metadata = { app: 'impulse', userId, kind }
    const pinned = await this.registry.primary(userId, kind)
    if (pinned) {
      try {
        return await this.resume({ sandboxId: pinned }, kind)
      } catch (err) {
        if (!isGone(err)) throw err
      }
    }
    // Nothing pinned, or the pinned sandbox is gone: the oldest live match.
    const [existing] = (await this.api.find(metadata)).filter((f) => f.sandboxId !== pinned)
    if (existing) {
      await this.registry.setPrimary(userId, kind, existing.sandboxId)
      return this.resume(existing, kind)
    }

    const proxy = await this.egress?.(userId)
    const sbx = await this.api.create(this.templates[kind], {
      metadata,
      timeoutMs: this.idleMs,
      idempotencyKey: createKey(userId, kind, this.now(), pinned),
      lifecycle: { onTimeout: 'pause', autoResume: true },
      network: {
        allowPublicTraffic: false,
        // Chrome refuses DevTools requests whose Host is not localhost or an IP.
        ...(kind === 'browser' ? { maskRequestHost: 'localhost:${PORT}' } : {}),
        ...(proxy ? { egressProxy: proxy } : {}),
      },
    })
    if (sbx.trafficAccessToken) await this.registry.setToken(sbx.sandboxId, sbx.trafficAccessToken)
    await this.registry.setPrimary(userId, kind, sbx.sandboxId)
    if (kind === 'browser') await this.restoreProfile(userId, sbx)
    return sbx
  }

  /**
   * Resumes a paused sandbox. A snapshot taken while its guest agent was not
   * answering cannot come back with memory; it is cold-booted from its disk
   * instead, and Chrome, which the template started at build time, is started
   * again by hand.
   */
  private async resume(found: FoundSandbox, kind: MachineKind): Promise<SandboxLike> {
    const reboot = async () => {
      const sbx = await this.api.connect(found.sandboxId, { timeoutMs: this.idleMs, onResume: 'reboot' })
      if (kind === 'browser') await sbx.commands.run(START_SCRIPT, { background: true })
      return sbx
    }
    if (found.envdUnresponsiveAtPause) return reboot()
    try {
      return await this.api.connect(found.sandboxId, { timeoutMs: this.idleMs })
    } catch (err) {
      if (unresumable(err)) return reboot()
      throw err
    }
  }

  /**
   * The user's own browser, with their saved logins. One lease at a time:
   * releasing pauses the sandbox, which would freeze a second holder's task.
   * Parallel work takes forks instead.
   */
  async browser(userId: string, opts: { keepCountry?: boolean } = {}): Promise<BrowserLease> {
    // The lease is kept where every copy of the app can see it: two tasks for one person may be running on
    // two copies, and a second holder would be frozen when the first lets go and pauses the browser.
    const holder = `${REPLICA}:${randomUUID()}`
    if (!(await this.registry.lease(userId, holder, 3 * this.keepAliveMs))) {
      throw new Error(`the browser of ${userId} is already leased; use forkBrowsers for parallel work`)
    }
    try {
      const sbx = await this.ensure(userId, 'browser')
      const lease = await this.lease(sbx, true, userId, async () => {
        try {
          await this.exportProfile(userId, sbx).catch((err) => this.warn(`profile export failed for ${userId}`, err))
          await sbx.pause()
        } finally {
          await this.registry.unlease(userId, holder).catch((err) => this.warn('could not let go of the browser lease', err))
        }
      }, () => this.registry.renew(userId, holder))
      await this.settle(userId, sbx, lease, opts.keepCountry === true)
      return lease
    } catch (err) {
      await this.registry.unlease(userId, holder).catch(() => {})
      throw err
    }
  }

  /**
   * Gets a leased browser ready: nothing leaks around the proxy, it is in the right country, and its address
   * works. A new task starts in the person's own country, wherever the last one left the browser. A task that
   * is being resumed stays where it was (`keepCountry`): it may be half-way through a checkout abroad, and
   * moving would also restart Chrome and lose the page it is waiting on.
   *
   * Where the browser is, is read from the sandbox itself, so it survives a restart of this process.
   */
  private async settle(userId: string, sbx: SandboxLike, lease: BrowserLease, keepCountry: boolean): Promise<void> {
    if (!this.egress) return
    try {
      await this.keepTrafficOnProxy(sbx, lease)
      const home = countryOfProxy((await this.egress(userId))?.username)
      const now = countryOfProxy(await this.api.proxyOf(sbx.sandboxId).catch(() => undefined))
      lease.home = home
      lease.country = now ?? home
      if (!keepCountry && home && now && now !== home) {
        const back = await lease.freshAddress(home)
        if (!back.moved) this.warn(`could not bring the browser of ${userId} home from ${now}`, new Error(back.why ?? 'unknown'))
        return
      }
      await this.workingAddress(userId, sbx, lease.country)
    } catch (err) {
      // Never a reason to fail the lease: the task finds out soon enough if the browser cannot load a page.
      this.warn(`could not settle the browser of ${userId}`, err)
    }
  }

  /**
   * Extra browsers for parallel work: copies of the user's browser as it is
   * now, logins included. Nothing they learn is kept.
   */
  async forkBrowsers(userId: string, count: number): Promise<BrowserLease[]> {
    const open = this.forks.get(userId) ?? 0
    // The primary counts as one of the five.
    if (count < 1 || open + count > MAX_BROWSER_LEASES - 1) {
      throw new Error(`a user may hold ${MAX_BROWSER_LEASES} browsers at once; ${open + 1} are open and ${count} more were asked for`)
    }
    const primary = await this.ensure(userId, 'browser')
    const results = await this.api.fork(primary.sandboxId, { count, timeoutMs: this.idleMs })
    const leases: BrowserLease[] = []
    const failures: Error[] = []
    for (const r of results) {
      if (r instanceof Error) {
        failures.push(r)
        continue
      }
      // With the person's id: a fork has no pinned row, and its row must go when their account does.
      if (r.trafficAccessToken) await this.registry.setToken(r.sandboxId, r.trafficAccessToken, userId)
      this.forks.set(userId, (this.forks.get(userId) ?? 0) + 1)
      const done = () => this.forks.set(userId, Math.max(0, (this.forks.get(userId) ?? 1) - 1))
      try {
        const lease = await this.lease(r, false, userId, async () => (done(), await r.kill(), undefined))
        // A fork copies the primary as it is, which may be abroad in the middle of another task.
        await this.settle(userId, r, lease, false)
        leases.push(lease)
      } catch (err) {
        done()
        await r.kill().catch(() => {})
        failures.push(err as Error)
      }
    }
    if (leases.length === 0) throw new Error(`no browser fork came up: ${failures.map((f) => f.message).join('; ')}`)
    return leases
  }

  /**
   * Kills every sandbox a person has: those E2B lists under their id, forks included (a fork carries its
   * primary's metadata), and the `known` ones. Returns those still alive because their kill failed; one E2B no
   * longer has counts as gone. A listing that fails does not stop the rest, and the sweep finds what it missed.
   */
  async destroyAll(userId: string, known: string[] = []): Promise<string[]> {
    const ids = new Set(known)
    try {
      for (const s of await this.api.list({ app: 'impulse', userId })) ids.add(s.sandboxId)
    } catch (err) {
      this.warn(`could not list the sandboxes of ${userId}`, err)
    }
    const alive: string[] = []
    for (const id of ids) {
      await this.api.kill(id).catch((err) => {
        alive.push(id)
        this.warn(`could not kill sandbox ${id} of ${userId}`, err)
      })
    }
    return alive
  }

  /**
   * Kills sandboxes nobody will use again: a fork whose task died with its copy of the app (it pauses, and stays
   * paused, signed in as the person, for ever), a deleted account's whose kill failed, a second browser a race
   * made. A sandbox is killed only when all of these hold, and anything in doubt is left:
   * - It is paused. A running one may be in a task's hands: a fork's lease is kept in its own process only, and
   *   only a holder's keep-alive keeps a sandbox running past its idle timeout.
   * - It started over `olderThanMs` ago.
   * - Its person is in this database. Another copy of Impulse (a preview, a developer's) may use the same E2B
   *   account with people of its own, and their sandboxes are not this one's to judge.
   * - Their browser is not leased right now.
   * - It is not the pinned primary of a live account, and that person has a primary of its kind pinned: if not,
   *   there is no telling which of their sandboxes is the one to keep.
   * - For a live account, it is a browser. A browser comes back from the saved profile, but a computer's files
   *   have no other copy: a spare computer (a race, or a pinned one wrongly taken for gone) is only told of, for a
   *   person to look at. A deleted account's sandboxes of every kind are killed.
   * A listing or a lookup that fails throws, and nothing is killed. Returns what was killed and why, the spare
   * computers kept, and how many sandboxes belonged to people this database does not know.
   */
  async sweep(facts: SweepFacts, olderThanMs = 60 * 60_000): Promise<{ killed: Array<{ sandboxId: string; userId: string; why: string }>; spares: Array<{ sandboxId: string; userId: string }>; unknown: number }> {
    const doomed: Array<{ sandboxId: string; userId: string; why: string }> = []
    const spares: Array<{ sandboxId: string; userId: string }> = []
    let unknown = 0
    // A page at a time, and at most SWEEP_PART sandboxes asked about at once: the listing holds every sandbox of
    // every person, and one lookup of all their ids would pass the database's limit of 65,535 values. Only what
    // was judged doomed is held, and nothing is killed until every page has been judged, so a failed page kills nothing.
    for await (const page of this.api.pages({ app: 'impulse' })) {
      for (let i = 0; i < page.length; i += SWEEP_PART) {
        const part = page.slice(i, i + SWEEP_PART)
        unknown += await this.judge(part, facts, olderThanMs, doomed, spares)
      }
    }
    const killed: typeof doomed = []
    for (const d of doomed) {
      try {
        await this.api.kill(d.sandboxId)
        await facts.forget(d.sandboxId)
        killed.push(d)
      } catch (err) {
        // Its row stays, and the next sweep tries again.
        this.warn(`could not kill sandbox ${d.sandboxId} of ${d.userId}`, err)
      }
    }
    return { killed, spares, unknown }
  }

  /** Sorts one part of the listing into the doomed and the spare; returns how many belong to people not known here. */
  private async judge(listed: ListedSandbox[], facts: SweepFacts, olderThanMs: number, doomed: Array<{ sandboxId: string; userId: string; why: string }>, spares: Array<{ sandboxId: string; userId: string }>): Promise<number> {
    const people = await facts.people([...new Set(listed.map((s) => s.metadata.userId).filter((u): u is string => !!u))])
    let unknown = 0
    for (const s of listed) {
      const userId = s.metadata.userId ?? ''
      const p = people.get(userId)
      if (!p) unknown++
      if (!p || p.leased || s.state !== 'paused' || this.now() - s.startedAt.getTime() < olderThanMs) continue
      if (!p.live) doomed.push({ sandboxId: s.sandboxId, userId, why: 'the account is deleted' })
      else if (!p.pinned.some((x) => x.id === s.sandboxId) && p.pinned.some((x) => x.kind === s.metadata.kind)) {
        if (s.metadata.kind === 'browser') doomed.push({ sandboxId: s.sandboxId, userId, why: 'not their pinned browser' })
        else spares.push({ sandboxId: s.sandboxId, userId })
      }
    }
    return unknown
  }

  /** Runs a command in the user's computer (see `run`). */
  async exec(userId: string, cmd: string, opts: { root?: boolean; timeoutMs?: number } = {}): Promise<RunResult> {
    const sbx = await this.ensure(userId, 'computer')
    // The computer goes online through the same kind of address; check it now and then, not on every command.
    if (this.now() - (this.checkedAt.get(sbx.sandboxId) ?? 0) > 10 * 60_000) {
      this.checkedAt.set(sbx.sandboxId, this.now())
      await this.workingAddress(userId, sbx).catch((err) => this.warn('could not check the computer\'s address', err))
    }
    return this.run(sbx, cmd, opts)
  }

  /**
   * Runs a command on a sandbox the caller already has, after pushing the sandbox's deadline past the command's end.
   * The timeout is a deadline, not an idle timer, so a download or an ffmpeg longer than what was left of it would
   * be paused under the command. It goes to the larger of the idle time and the command's own timeout plus a minute,
   * and never earlier than one this process set, so a short command cannot cut a long one's back.
   *
   * A command that exits non-zero is a result: the SDK throws it (CommandExitError, carrying what was printed), and
   * it comes back here as one. Anything else (a command out of time, a sandbox out of reach) throws.
   */
  async run(sbx: SandboxLike, cmd: string, opts: { root?: boolean; timeoutMs?: number } = {}): Promise<RunResult> {
    // The SDK's own default.
    const timeoutMs = opts.timeoutMs ?? 60_000
    const now = Date.now()
    if (this.deadlines.size > 1000) this.deadlines.clear()
    const until = Math.max(now + Math.max(this.idleMs, timeoutMs + 60_000), this.deadlines.get(sbx.sandboxId) ?? 0)
    this.deadlines.set(sbx.sandboxId, until)
    await sbx.setTimeout(until - now)
    try {
      return (await sbx.commands.run(cmd, { ...(opts.root ? { user: 'root' } : {}), timeoutMs })) as RunResult
    } catch (err) {
      const e = err as Error & Partial<RunResult>
      if (e?.name === 'CommandExitError') return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', exitCode: e.exitCode ?? 1 }
      throw err
    }
  }

  /** Copies the primary's Chrome profile out, if the last copy is old enough. */
  async exportProfile(userId: string, sbx: SandboxLike, opts: { force?: boolean } = {}): Promise<boolean> {
    if (!opts.force) {
      const last = await this.profiles.savedAt(userId)
      if (last && this.now() - last.getTime() < this.profileEveryMs) return false
    }
    try {
      try {
        const token = sbx.trafficAccessToken ?? (await this.registry.token(sbx.sandboxId))
        // A nicety on the way to pausing: not worth the full wait.
        const cdp = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token, { withinMs: 30_000 })
        const live = await this.cookies.read(cdp)
        await sbx.files.write(COOKIE_FILE, JSON.stringify(live))
      } catch (err) {
        // The on-disk copy is still exported; only cookies set in the last ~30 s are at risk.
        this.warn('could not save live cookies with the profile', err)
      }
      const r = (await sbx.commands.run(`${PROFILE_SCRIPT} export ${ARCHIVE}`, { timeoutMs: 120_000 })) as RunResult
      if (r.exitCode !== 0) throw new Error(`profile export failed (${r.exitCode}): ${r.stderr.trim()}`)
      const data = await sbx.files.read(ARCHIVE, { format: 'bytes' })
      if (data.byteLength === 0) throw new Error('profile export produced an empty archive')
      await this.profiles.put(userId, data, new Date(this.now()))
      return true
    } finally {
      await this.forgetSignIns(sbx)
    }
  }

  /**
   * Removes the profile archive and the cookie file from the sandbox, whether or not the export or restore that
   * made them worked. The cookie file holds every live sign-in as plain JSON, readable by anything that can read
   * the sandbox's files; Chrome keeps its own copy, so nothing is lost.
   */
  private async forgetSignIns(sbx: SandboxLike): Promise<void> {
    await sbx.commands.run(`rm -f ${ARCHIVE} ${COOKIE_FILE}`).catch((err) => this.warn('could not remove the saved cookies from the sandbox', err))
  }

  /**
   * Puts the last exported profile into a fresh browser sandbox. The
   * template's script checks the archive, holds the start script's restart
   * loop, stops Chrome, swaps the profile in, and lets Chrome come back once
   * on it.
   */
  private async restoreProfile(userId: string, sbx: SandboxLike): Promise<boolean> {
    const saved = await this.profiles.get(userId)
    if (!saved) return false
    await sbx.files.write(ARCHIVE, new Blob([new Uint8Array(saved.data)]))
    try {
      const r = (await sbx.commands.run(`${PROFILE_SCRIPT} import ${ARCHIVE}`, { timeoutMs: 120_000 })) as RunResult
      if (r.exitCode !== 0) throw new Error(`profile restore failed (${r.exitCode}): ${r.stderr.trim()}`)
      try {
        const raw = new TextDecoder().decode(await sbx.files.read(COOKIE_FILE, { format: 'bytes' }))
        const token = sbx.trafficAccessToken ?? (await this.registry.token(sbx.sandboxId))
        const cdp = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token)
        await this.cookies.write(cdp, JSON.parse(raw))
      } catch (err) {
        this.warn('could not put saved cookies back into Chrome', err)
      }
      return true
    } finally {
      await this.forgetSignIns(sbx)
    }
  }

  /**
   * Makes sure a sandbox's address works before it is used. A residential address is someone's home
   * connection: it can go dead and stay dead for as long as the proxy keeps handing it out under the same
   * session name. One person's browser was pinned to such an address and could not load a page for a day.
   *
   * The address is replaced only on positive evidence: none of three unrelated sites answers, or the address
   * is in another country than asked. If the check itself cannot run, or says nothing, the sandbox is used
   * as it is. `country` is the one the proxy was asked for (two letters), when the caller knows it.
   */
  async workingAddress(userId: string, sbx: SandboxLike, country?: string): Promise<Exit | undefined> {
    if (!this.egress) return undefined
    let exit: Exit | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = (await sbx.commands.run(EXIT_CHECK, { timeoutMs: 20_000 })) as RunResult
        exit = parseExit(r.stdout)
      } catch (err) {
        this.warn('could not check the address', err)
        return exit
      }
      const wrongPlace = !!country && !!exit.country && exit.country !== country.toUpperCase()
      if (exit.alive) this.dead.delete(sbx.sandboxId)
      if (exit.alive && !wrongPlace) return exit
      this.warn(`the address of ${userId} is ${exit.alive ? `in ${exit.country}, not ${country}` : 'dead'}; taking a fresh one`, new Error(`attempt ${attempt + 1}`))
      // The first replacement stays on the home networks; if that is dead too, the next come from the whole
      // pool, so trouble on one network cannot leave them with no address.
      const proxy = await this.egress(userId, `${this.now().toString(36)}${attempt}`, country, attempt >= 1)
      if (!proxy) return exit
      await this.api.setProxy(sbx.sandboxId, proxy)
      this.moves.set(sbx.sandboxId, (this.moves.get(sbx.sandboxId) ?? 0) + 1)
    }
    // The third replacement has not been tried yet: look once more before calling it.
    const last = (await sbx.commands.run(EXIT_CHECK, { timeoutMs: 20_000 }).catch(() => undefined)) as RunResult | undefined
    if (last) exit = parseExit(last.stdout)
    if (exit?.alive) {
      this.dead.delete(sbx.sandboxId)
      return exit
    }
    // Four addresses in a row, from the home networks and from the whole pool, reached nothing: that is the
    // proxy failing, not an unlucky address. Going on regardless cost one person twelve minutes of a browser
    // that could not open any page, and replies that said it was working. Say it is offline, so the work
    // stops at once and says why, and tell the people who run Impulse.
    this.warn(`no working address found for ${userId}; the sandbox is offline`, new Error('proxy'))
    if (exit && !exit.alive) {
      this.dead.add(sbx.sandboxId)
      this.onOffline?.(userId)
    }
    return exit
  }

  /** Whether a sandbox's last address check found no way online at all. */
  offline(sandboxId: string): boolean {
    return this.dead.has(sandboxId)
  }

  /** Makes sure the browser's Chrome sends nothing around the proxy (see CHROME_POLICY). */
  private async keepTrafficOnProxy(sbx: SandboxLike, lease: BrowserLease): Promise<void> {
    const has = (await sbx.commands.run(`cat ${POLICY_FILE} 2>/dev/null; true`, { timeoutMs: 15_000 }).catch(() => undefined)) as RunResult | undefined
    if (has?.stdout.trim() === CHROME_POLICY) return
    // The policy takes effect when Chrome starts, so Chrome is restarted once, with its cookies carried over.
    lease.cdp = await this.restartChrome(sbx, lease.cdp, POLICY_CMD)
  }

  /**
   * Restarts Chrome on the same profile (its start loop brings it back), after running `first` as root.
   * Chrome writes cookies to disk only now and then, so the live ones are read before and put back after:
   * every sign-in stays. Returns Chrome's new DevTools address.
   */
  private async restartChrome(sbx: SandboxLike, cdp: CdpEndpoint, first = 'true'): Promise<CdpEndpoint> {
    const cookies = await within(this.cookies.read(cdp), 20_000, 'reading the cookies').catch((err) => (this.warn('could not carry cookies across a browser restart', err), undefined))
    await sbx.commands.run(`${first}; ${RESTART_CHROME}`, { user: 'root', timeoutMs: 30_000 })
    const token = sbx.trafficAccessToken ?? (await this.registry.token(sbx.sandboxId))
    // The old Chrome takes a moment to go: wait for a DevTools address that is not the old one. One deadline for
    // the whole wait, as for a single lookup; the count only ends it where no time passes (tests).
    const until = Date.now() + CDP_WAIT_MS
    let next = cdp
    for (let i = 0; i < CDP_WAIT_MS / 500; i++) {
      next = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token, { withinMs: Math.max(1_000, until - Date.now()) })
      if (next.wsEndpoint !== cdp.wsEndpoint || Date.now() >= until) break
      await this.sleep(500)
    }
    if (cookies?.length) await within(this.cookies.write(next, cookies), 20_000, 'restoring the cookies').catch((err) => this.warn('could not put cookies back after a browser restart', err))
    return next
  }

  /**
   * Moves a running browser to a different address: in `country` (two letters), or a fresh one where it is.
   * The address is checked before the browser is moved onto it; if none can be had there, the browser stays
   * online where it was. Chrome restarts so that no open connection stays on the old address; sign-ins are kept.
   */
  async freshAddress(userId: string, sbx: SandboxLike, lease: BrowserLease, country?: string): Promise<Move> {
    if (!this.egress) return { moved: false, why: 'there is no proxy to change' }
    const to = country === undefined ? lease.country : countryCode(country)
    if (country !== undefined && !to) return { moved: false, ...(lease.country ? { country: lease.country } : {}), why: `"${country}" is not a country code` }
    const fresh = this.now().toString(36)
    const proxy = await this.egress(userId, fresh, to)
    if (!proxy) return { moved: false, why: 'there is no proxy to change' }
    await this.api.setProxy(sbx.sandboxId, proxy)
    const exit = await this.workingAddress(userId, sbx, to)
    if (exit && (!exit.alive || (to && exit.country && exit.country !== to))) {
      // Nothing usable there. Go back online where the browser was, on a fresh address.
      const back = await this.egress(userId, `${fresh}b`, lease.country)
      if (back) await this.api.setProxy(sbx.sandboxId, back)
      return { moved: false, ...(lease.country ? { country: lease.country } : {}), why: `no working address could be had in ${to ?? 'that country'}` }
    }
    lease.cdp = await this.restartChrome(sbx, lease.cdp)
    if (to) lease.country = to
    return { moved: true, ...(lease.country ? { country: lease.country } : {}) }
  }

  private async lease(sbx: SandboxLike, primary: boolean, userId: string, end: () => Promise<void>, stillHere?: () => Promise<void>): Promise<BrowserLease> {
    const token = sbx.trafficAccessToken ?? (await this.registry.token(sbx.sandboxId))
    const cdp = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token)
    // The sandbox's timeout is a deadline, not an idle timer: a task longer
    // than idleMs would be paused under the agent. Push it back while held.
    const keepAlive = setInterval(() => {
      sbx.setTimeout(this.idleMs).catch(() => {})
      void stillHere?.().catch(() => {})
    }, this.keepAliveMs)
    keepAlive.unref()
    let released = false
    const lease: BrowserLease = {
      sandboxId: sbx.sandboxId,
      primary,
      cdp,
      freshAddress: (country?: string) => this.freshAddress(userId, sbx, lease, country),
      offline: () => this.dead.has(sbx.sandboxId),
      checkAddress: async () => {
        const before = this.moves.get(sbx.sandboxId) ?? 0
        await this.workingAddress(userId, sbx, lease.country)
        return (this.moves.get(sbx.sandboxId) ?? 0) > before
      },
      refresh: async () => {
        lease.cdp = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token)
      },
      release: async () => {
        if (released) return
        released = true
        clearInterval(keepAlive)
        await end()
      },
    }
    return lease
  }
}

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
import { createHash } from 'node:crypto'
import { Sandbox } from 'e2b'
import { type CdpEndpoint, resolveCdp } from './cdp.ts'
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

/** The E2B calls this module makes, so tests can stand in for the service. */
export interface SandboxApi {
  create(template: string, opts: Record<string, unknown>): Promise<SandboxLike>
  connect(sandboxId: string, opts: Record<string, unknown>): Promise<SandboxLike>
  find(metadata: Record<string, string>): Promise<FoundSandbox[]>
  fork(sandboxId: string, opts: Record<string, unknown>): Promise<Array<SandboxLike | Error>>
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
  setToken(sandboxId: string, token: string): Promise<void>
  primary(userId: string, kind: MachineKind): Promise<string | undefined>
  setPrimary(userId: string, kind: MachineKind, sandboxId: string): Promise<void>
}

export class MemorySandboxRegistry implements SandboxRegistry {
  private readonly tokens = new Map<string, string>()
  private readonly primaries = new Map<string, string>()
  async token(id: string) {
    return this.tokens.get(id)
  }
  async setToken(id: string, token: string) {
    this.tokens.set(id, token)
  }
  async primary(userId: string, kind: MachineKind) {
    return this.primaries.get(`${userId}\0${kind}`)
  }
  async setPrimary(userId: string, kind: MachineKind, id: string) {
    this.primaries.set(`${userId}\0${kind}`, id)
  }
}

/** Durable copies of each user's Chrome profile. Production backs this with S3. */
export interface ProfileStore {
  get(userId: string): Promise<{ data: Uint8Array; savedAt: Date } | undefined>
  put(userId: string, data: Uint8Array, savedAt: Date): Promise<void>
}

export class MemoryProfileStore implements ProfileStore {
  private readonly profiles = new Map<string, { data: Uint8Array; savedAt: Date }>()
  async get(userId: string) {
    return this.profiles.get(userId)
  }
  async put(userId: string, data: Uint8Array, savedAt: Date) {
    this.profiles.set(userId, { data, savedAt })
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
  /** The SOCKS5 proxy a user's sandboxes leave through (an address in their country). */
  egress?: (userId: string) => Promise<EgressProxy | undefined>
  /** Live cookie access over DevTools (replaced in tests). */
  cookies?: CookieJar
  /** Failures that must not fail the task but must be seen (a profile export). */
  warn?: (message: string, err: unknown) => void
}

export interface BrowserLease {
  sandboxId: string
  /** The primary keeps what it learns (new logins); a fork does not. */
  primary: boolean
  cdp: CdpEndpoint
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
  private readonly egress: ((userId: string) => Promise<EgressProxy | undefined>) | undefined
  private readonly now: () => number
  private readonly warn: (message: string, err: unknown) => void
  /** Users whose primary browser is leased by this process right now. */
  private readonly heldPrimaries = new Set<string>()
  /** Open fork leases per user, to hold the line at MAX_BROWSER_LEASES. */
  private readonly forks = new Map<string, number>()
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
    this.now = opts.now ?? Date.now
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
      if (err instanceof Error && err.message.includes(UNRESPONSIVE)) return reboot()
      throw err
    }
  }

  /**
   * The user's own browser, with their saved logins. One lease at a time:
   * releasing pauses the sandbox, which would freeze a second holder's task.
   * Parallel work takes forks instead.
   */
  async browser(userId: string): Promise<BrowserLease> {
    if (this.heldPrimaries.has(userId)) {
      throw new Error(`the browser of ${userId} is already leased; use forkBrowsers for parallel work`)
    }
    this.heldPrimaries.add(userId)
    try {
      const sbx = await this.ensure(userId, 'browser')
      return await this.lease(sbx, true, async () => {
        try {
          await this.exportProfile(userId, sbx).catch((err) => this.warn(`profile export failed for ${userId}`, err))
          await sbx.pause()
        } finally {
          this.heldPrimaries.delete(userId)
        }
      })
    } catch (err) {
      this.heldPrimaries.delete(userId)
      throw err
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
      if (r.trafficAccessToken) await this.registry.setToken(r.sandboxId, r.trafficAccessToken)
      this.forks.set(userId, (this.forks.get(userId) ?? 0) + 1)
      const done = () => this.forks.set(userId, Math.max(0, (this.forks.get(userId) ?? 1) - 1))
      try {
        leases.push(await this.lease(r, false, async () => (done(), await r.kill(), undefined)))
      } catch (err) {
        done()
        await r.kill().catch(() => {})
        failures.push(err as Error)
      }
    }
    if (leases.length === 0) throw new Error(`no browser fork came up: ${failures.map((f) => f.message).join('; ')}`)
    return leases
  }

  /** Runs a command in the user's computer. */
  async exec(userId: string, cmd: string, opts: { root?: boolean; timeoutMs?: number } = {}) {
    const sbx = await this.ensure(userId, 'computer')
    return sbx.commands.run(cmd, {
      ...(opts.root ? { user: 'root' } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    }) as Promise<RunResult>
  }

  /** Copies the primary's Chrome profile out, if the last copy is old enough. */
  async exportProfile(userId: string, sbx: SandboxLike, opts: { force?: boolean } = {}): Promise<boolean> {
    if (!opts.force) {
      const last = await this.profiles.get(userId)
      if (last && this.now() - last.savedAt.getTime() < this.profileEveryMs) return false
    }
    try {
      const token = sbx.trafficAccessToken ?? (await this.registry.token(sbx.sandboxId))
      const cdp = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token, { attempts: 10 })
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
    await sbx.commands.run(`rm -f ${ARCHIVE}`)
    return true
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
    const r = (await sbx.commands.run(`${PROFILE_SCRIPT} import ${ARCHIVE}`, { timeoutMs: 120_000 })) as RunResult
    if (r.exitCode !== 0) throw new Error(`profile restore failed (${r.exitCode}): ${r.stderr.trim()}`)
    try {
      const raw = new TextDecoder().decode(await sbx.files.read(COOKIE_FILE, { format: 'bytes' }))
      const token = sbx.trafficAccessToken ?? (await this.registry.token(sbx.sandboxId))
      const cdp = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token, { attempts: 60 })
      await this.cookies.write(cdp, JSON.parse(raw))
    } catch (err) {
      this.warn('could not put saved cookies back into Chrome', err)
    }
    return true
  }

  private async lease(sbx: SandboxLike, primary: boolean, end: () => Promise<void>): Promise<BrowserLease> {
    const token = sbx.trafficAccessToken ?? (await this.registry.token(sbx.sandboxId))
    const cdp = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token, { attempts: 60 })
    // The sandbox's timeout is a deadline, not an idle timer: a task longer
    // than idleMs would be paused under the agent. Push it back while held.
    const keepAlive = setInterval(() => {
      sbx.setTimeout(this.idleMs).catch(() => {})
    }, this.keepAliveMs)
    keepAlive.unref()
    let released = false
    return {
      sandboxId: sbx.sandboxId,
      primary,
      cdp,
      release: async () => {
        if (released) return
        released = true
        clearInterval(keepAlive)
        await end()
      },
    }
  }
}

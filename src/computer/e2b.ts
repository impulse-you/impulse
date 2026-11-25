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

export const DEVTOOLS_PORT = 9222
export const MAX_BROWSER_LEASES = 5
export const PROFILE_DIR = '/home/user/.config/impulse/chrome'
const START_SCRIPT = '/usr/local/bin/impulse-browser-start'
const UNRESPONSIVE = 'sandbox_snapshot_guest_agent_unresponsive'

export type MachineKind = 'computer' | 'browser'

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
 * Where traffic tokens are kept between processes. A sandbox's token is
 * handed out at create; whether a later connect returns it again is not
 * something to depend on, so it is stored. Production backs this with the
 * database.
 */
export interface TokenStore {
  get(sandboxId: string): Promise<string | undefined>
  set(sandboxId: string, token: string): Promise<void>
}

export class MemoryTokenStore implements TokenStore {
  private readonly tokens = new Map<string, string>()
  async get(id: string) {
    return this.tokens.get(id)
  }
  async set(id: string, token: string) {
    this.tokens.set(id, token)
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
  tokens?: TokenStore
  profiles?: ProfileStore
  api?: SandboxApi
  resolveCdp?: typeof resolveCdp
  now?: () => number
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
      const page = Sandbox.list({ apiKey, query: { metadata, state: ['running', 'paused'] } })
      return page.nextItems()
    },
    fork: (id, opts) => Sandbox.fork(id, { apiKey, ...opts }) as Promise<Array<SandboxLike | Error>>,
  }
}

/**
 * An idempotency key for "make this user's sandbox of this kind". Two calls
 * racing in different processes within the same window get one sandbox.
 * Keys must be lowercase letters, digits and hyphens.
 */
export function createKey(userId: string, kind: MachineKind, now: number, windowMs = 10 * 60_000): string {
  const h = createHash('sha256').update(`${userId}\0${kind}`).digest('hex').slice(0, 32)
  return `impulse-${kind}-${h}-${Math.floor(now / windowMs)}`
}

const tarExcludes = ['Cache', 'Code Cache', 'GPUCache', 'GrShaderCache', 'ShaderCache', 'Service Worker/CacheStorage', 'Crashpad']
  .map((d) => `--exclude='*/${d}'`)
  .join(' ')

export class E2BMachines {
  private readonly api: SandboxApi
  private readonly templates: { computer: string; browser: string }
  private readonly idleMs: number
  private readonly keepAliveMs: number
  private readonly profileEveryMs: number
  private readonly tokens: TokenStore
  private readonly profiles: ProfileStore
  private readonly resolve: typeof resolveCdp
  private readonly now: () => number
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
    this.tokens = opts.tokens ?? new MemoryTokenStore()
    this.profiles = opts.profiles ?? new MemoryProfileStore()
    this.resolve = opts.resolveCdp ?? resolveCdp
    this.now = opts.now ?? Date.now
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
    const [existing] = await this.api.find(metadata)
    if (existing) return this.resume(existing, kind)

    const sbx = await this.api.create(this.templates[kind], {
      metadata,
      timeoutMs: this.idleMs,
      idempotencyKey: createKey(userId, kind, this.now()),
      lifecycle: { onTimeout: 'pause', autoResume: true },
      network: {
        allowPublicTraffic: false,
        // Chrome refuses DevTools requests whose Host is not localhost or an IP.
        ...(kind === 'browser' ? { maskRequestHost: 'localhost:${PORT}' } : {}),
      },
    })
    if (sbx.trafficAccessToken) await this.tokens.set(sbx.sandboxId, sbx.trafficAccessToken)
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

  /** The user's own browser, with their saved logins. One at a time per user. */
  async browser(userId: string): Promise<BrowserLease> {
    const sbx = await this.ensure(userId, 'browser')
    return this.lease(sbx, true, async () => {
      await this.exportProfile(userId, sbx).catch(() => {})
      await sbx.pause()
    })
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
      if (r.trafficAccessToken) await this.tokens.set(r.sandboxId, r.trafficAccessToken)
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
    const out = '/tmp/impulse-profile.tgz'
    const r = (await sbx.commands.run(`tar -C ${PROFILE_DIR}/.. ${tarExcludes} -czf ${out} chrome`, { timeoutMs: 120_000 })) as RunResult
    if (r.exitCode !== 0 && r.exitCode !== 1) throw new Error(`profile export failed: ${r.stderr}`) // 1 = a file changed while read
    await this.profiles.put(userId, await sbx.files.read(out, { format: 'bytes' }), new Date(this.now()))
    await sbx.commands.run(`rm -f ${out}`)
    return true
  }

  /**
   * Puts the last exported profile into a fresh browser sandbox. The start
   * script's restart loop is paused while Chrome is stopped and the profile
   * swapped, so Chrome comes back once, on the restored profile.
   */
  private async restoreProfile(userId: string, sbx: SandboxLike): Promise<boolean> {
    const saved = await this.profiles.get(userId)
    if (!saved) return false
    const tgz = '/tmp/impulse-profile.tgz'
    await sbx.files.write(tgz, new Blob([new Uint8Array(saved.data)]))
    const r = (await sbx.commands.run(
      [
        `pkill -STOP -f ${START_SCRIPT}`,
        `pkill -f -- '--user-data-dir=${PROFILE_DIR}'`,
        `for i in $(seq 1 50); do pgrep -f -- '--user-data-dir=${PROFILE_DIR}' >/dev/null || break; sleep 0.1; done`,
        `rm -rf ${PROFILE_DIR} && tar -C ${PROFILE_DIR}/.. -xzf ${tgz} && rm -f ${tgz}`,
        `pkill -CONT -f ${START_SCRIPT}`,
      ].join(' ; '),
      { timeoutMs: 120_000 },
    )) as RunResult
    if (r.exitCode !== 0) throw new Error(`profile restore failed: ${r.stderr}`)
    return true
  }

  private async lease(sbx: SandboxLike, primary: boolean, end: () => Promise<void>): Promise<BrowserLease> {
    const token = sbx.trafficAccessToken ?? (await this.tokens.get(sbx.sandboxId))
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

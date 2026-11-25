// A user's machines on E2B.
//
// Each user has up to two long-lived sandboxes, found by metadata:
//   computer  files, code, documents (template impulse-computer)
//   browser   headed Chrome holding the user's logins (template impulse-browser)
//
// Both auto-pause on timeout with memory kept, so the next task resumes with
// Chrome still logged in. Parallel browsing uses forks of the browser sandbox:
// a fork starts with the same logins, and is thrown away when its lease ends,
// so only the primary ever saves new ones.
import { Sandbox } from 'e2b'
import { type CdpEndpoint, resolveCdp } from './cdp.ts'

export const DEVTOOLS_PORT = 9222
export const MAX_BROWSER_LEASES = 5

export type MachineKind = 'computer' | 'browser'

/** What this module needs from a sandbox. The E2B `Sandbox` satisfies it. */
export interface SandboxLike {
  readonly sandboxId: string
  readonly trafficAccessToken?: string
  getHost(port: number): string
  pause(): Promise<boolean>
  kill(): Promise<boolean>
  commands: { run(cmd: string, opts?: { user?: string; timeoutMs?: number }): Promise<{ stdout: string; stderr: string; exitCode: number }> }
}

/** The E2B calls this module makes, so tests can stand in for the service. */
export interface SandboxApi {
  create(template: string, opts: Record<string, unknown>): Promise<SandboxLike>
  connect(sandboxId: string, opts: Record<string, unknown>): Promise<SandboxLike>
  find(metadata: Record<string, string>): Promise<Array<{ sandboxId: string }>>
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

export interface E2BMachinesOptions {
  apiKey: string
  templates?: { computer: string; browser: string }
  /** How long a sandbox stays up after its last use before auto-pausing. */
  idleMs?: number
  tokens?: TokenStore
  api?: SandboxApi
  resolveCdp?: typeof resolveCdp
}

export interface BrowserLease {
  sandboxId: string
  /** The primary keeps what it learns (new logins); a fork does not. */
  primary: boolean
  cdp: CdpEndpoint
  /** Pauses the primary, or destroys a fork. Safe to call twice. */
  release(): Promise<void>
}

function e2bApi(apiKey: string): SandboxApi {
  return {
    create: (template, opts) => Sandbox.create(template, { apiKey, ...opts }),
    connect: (id, opts) => Sandbox.connect(id, { apiKey, ...opts }),
    async find(metadata) {
      const page = Sandbox.list({ apiKey, query: { metadata, state: ['running', 'paused'] } })
      return page.nextItems()
    },
    fork: (id, opts) => Sandbox.fork(id, { apiKey, ...opts }),
  }
}

export class E2BMachines {
  private readonly api: SandboxApi
  private readonly templates: { computer: string; browser: string }
  private readonly idleMs: number
  private readonly tokens: TokenStore
  private readonly resolve: typeof resolveCdp
  /** Open fork leases per user, to hold the line at MAX_BROWSER_LEASES. */
  private readonly forks = new Map<string, number>()

  constructor(opts: E2BMachinesOptions) {
    this.api = opts.api ?? e2bApi(opts.apiKey)
    this.templates = opts.templates ?? { computer: 'impulse-computer', browser: 'impulse-browser' }
    this.idleMs = opts.idleMs ?? 10 * 60_000
    this.tokens = opts.tokens ?? new MemoryTokenStore()
    this.resolve = opts.resolveCdp ?? resolveCdp
  }

  /** The user's sandbox of this kind, running: resumed if paused, created if absent. */
  async ensure(userId: string, kind: MachineKind): Promise<SandboxLike> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) throw new Error(`bad user id ${JSON.stringify(userId)}`)
    const metadata = { app: 'impulse', userId, kind }
    const [existing] = await this.api.find(metadata)
    if (existing) return this.api.connect(existing.sandboxId, { timeoutMs: this.idleMs })
    const sbx = await this.api.create(this.templates[kind], {
      metadata,
      timeoutMs: this.idleMs,
      lifecycle: { onTimeout: 'pause', autoResume: true },
      network: {
        allowPublicTraffic: false,
        // Chrome refuses DevTools requests whose Host is not localhost or an IP.
        ...(kind === 'browser' ? { maskRequestHost: 'localhost:${PORT}' } : {}),
      },
    })
    if (sbx.trafficAccessToken) await this.tokens.set(sbx.sandboxId, sbx.trafficAccessToken)
    return sbx
  }

  /** The user's own browser, with their saved logins. One at a time per user. */
  async browser(userId: string): Promise<BrowserLease> {
    const sbx = await this.ensure(userId, 'browser')
    return this.lease(sbx, true, () => sbx.pause().then(() => undefined))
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
      try {
        leases.push(
          await this.lease(r, false, async () => {
            this.forks.set(userId, Math.max(0, (this.forks.get(userId) ?? 1) - 1))
            await r.kill()
          }),
        )
      } catch (err) {
        this.forks.set(userId, Math.max(0, (this.forks.get(userId) ?? 1) - 1))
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
    })
  }

  private async lease(sbx: SandboxLike, primary: boolean, end: () => Promise<void>): Promise<BrowserLease> {
    const token = sbx.trafficAccessToken ?? (await this.tokens.get(sbx.sandboxId))
    const cdp = await this.resolve(sbx.getHost(DEVTOOLS_PORT), token)
    let released = false
    return {
      sandboxId: sbx.sandboxId,
      primary,
      cdp,
      release: async () => {
        if (released) return
        released = true
        await end()
      },
    }
  }
}

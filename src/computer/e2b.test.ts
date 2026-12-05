import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GuestUnresponsiveError } from 'e2b'
import { CHROME_POLICY, E2BMachines, MemoryProfileStore, MemorySandboxRegistry, createKey, type FoundSandbox, type SandboxApi, type SandboxLike, type SandboxRegistry } from './e2b.ts'
import { trafficHeaders } from './cdp.ts'
import { countryOfNetwork, homeCountry, homeNetworks, proxyFor } from './egress.ts'

// These tests describe addresses drawn from a country's whole pool; home networks have their own test below.
process.env.IMPULSE_EGRESS_NETWORKS = ''

// A stand-in for E2B that records what was asked of it.
function fakeE2B(opts: { proxy?: boolean; exit?: (proxyUsername: string) => { alive: boolean; country?: string } | 'broken'; unresponsive?: Set<string>; connectThrows?: Set<string>; sdkRefuses?: Set<string>; registry?: SandboxRegistry; profiles?: MemoryProfileStore; idleMs?: number; keepAliveMs?: number; exportFails?: boolean; offline?: (userId: string) => void } = {}) {
  const log: string[] = []
  const sandboxes = new Map<string, { metadata: Record<string, string>; opts: Record<string, unknown> }>()
  const files = new Map<string, Uint8Array>()
  const killed = new Set<string>()
  /** The proxy username each sandbox goes online through. */
  const proxies = new Map<string, string>()
  /** How many times each sandbox's Chrome was restarted: its DevTools address changes each time. */
  const restarts = new Map<string, number>()
  /** Whether each sandbox has the Chrome policy file. */
  const policy = new Set<string>()
  const warnings: string[] = []
  let n = 0
  let clock = 1_000_000
  const make = (id: string, token: string | undefined): SandboxLike => ({
    sandboxId: id,
    ...(token ? { trafficAccessToken: token } : {}),
    getHost: (port) => `${port}-${id}.e2b.app`,
    pause: async () => (log.push(`pause ${id}`), true),
    kill: async () => (log.push(`kill ${id}`), killed.add(id), sandboxes.delete(id), true),
    setTimeout: async (ms) => void log.push(`timeout ${id} ${ms}`),
    commands: {
      run: async (cmd, o) => {
        log.push(`run ${id}${o?.background ? ' bg' : ''} ${cmd.split(' ')[0]}`)
        if (cmd.startsWith('cat /etc/opt/chrome/policies')) return { stdout: policy.has(id) ? CHROME_POLICY : '', stderr: '', exitCode: 0 }
        if (cmd.includes('pkill -TERM')) {
          restarts.set(id, (restarts.get(id) ?? 0) + 1)
          if (cmd.includes('impulse.json')) policy.add(id)
          log.push(`restart ${id}`)
        }
        // The address check: answers as the proxy the sandbox is on would.
        if (cmd.startsWith('cd /tmp && rm -f .ex1')) {
          const name = proxies.get(id) ?? ''
          const e = opts.exit?.(name) ?? { alive: true, country: name.match(/-country-([a-z]{2})-/)?.[1]?.toUpperCase() }
          if (e === 'broken') throw new Error('command failed')
          return { stdout: e.alive ? `codes 0 0 0 \n@@\n${JSON.stringify({ ip: '1.2.3.4', country: e.country, timezone: 'Asia/Kolkata' })}\n@@\n{}` : 'codes 35 35 35 \n@@\n\n@@\n', stderr: '', exitCode: 0 }
        }
        if (cmd.startsWith('/usr/local/bin/impulse-profile export')) {
          if (opts.exportFails) return { stdout: '', stderr: 'disk full', exitCode: 2 }
          files.set(`${id}:/tmp/impulse-profile.tgz`, new TextEncoder().encode(`profile-of-${id}`))
        }
        // The archive holds the cookie file the export saved, and the import lays it down in the profile again.
        if (cmd.startsWith('/usr/local/bin/impulse-profile import')) files.set(`${id}:${COOKIE_FILE}`, new TextEncoder().encode(JSON.stringify([{ name: 'sid', value: 'restored' }])))
        if (cmd.startsWith('rm -f ')) for (const p of cmd.slice(6).split(' ')) files.delete(`${id}:${p}`)
        return { stdout: '', stderr: '', exitCode: 0 }
      },
    },
    files: {
      read: async (p) => files.get(`${id}:${p}`) ?? new Uint8Array(),
      write: async (p, data) => {
        log.push(`write ${id} ${p}`)
        files.set(`${id}:${p}`, new Uint8Array(await new Blob([data as Blob]).arrayBuffer()))
      },
    },
  })
  const api: SandboxApi = {
    async create(template, o) {
      const id = `sbx${++n}`
      sandboxes.set(id, { metadata: o.metadata as Record<string, string>, opts: o })
      const px = (o.network as { egressProxy?: { username?: string } } | undefined)?.egressProxy?.username
      if (px) proxies.set(id, px)
      log.push(`create ${template} ${id}`)
      return make(id, `tok-${id}`)
    },
    // A reconnect hands back no token, the case the token store exists for.
    async connect(id, o) {
      if (killed.has(id)) {
        const e = new Error(`sandbox ${id} not found`)
        e.name = 'SandboxNotFoundError'
        throw e
      }
      // E2B answers 409 for such a snapshot whether or not the caller saw the flag.
      if ((opts.connectThrows?.has(id) || opts.unresponsive?.has(id)) && o.onResume !== 'reboot') {
        throw new Error('409: sandbox_snapshot_guest_agent_unresponsive')
      }
      // As the SDK (2.64.0) throws it: the code is on the class, and the message is the server's own words.
      if (opts.sdkRefuses?.has(id) && o.onResume !== 'reboot') {
        throw new GuestUnresponsiveError('Sandbox snapshot cannot be resumed with its memory. Resume the sandbox with `onResume: \'reboot\'`.')
      }
      log.push(`connect ${id}${o.onResume ? ` ${o.onResume}` : ''}`)
      return make(id, undefined)
    },
    async find(metadata): Promise<FoundSandbox[]> {
      return [...sandboxes]
        .filter(([, s]) => Object.entries(metadata).every(([k, v]) => s.metadata[k] === v))
        .map(([sandboxId]) => ({ sandboxId, ...(opts.unresponsive?.has(sandboxId) ? { envdUnresponsiveAtPause: true } : {}) }))
    },
    // A fork carries its source's metadata, and here is listed first, so a
    // metadata search alone could mistake it for the primary.
    async proxyOf(id) {
      return proxies.get(id)
    },
    async setProxy(id, proxy) {
      proxies.set(id, proxy.username ?? '')
      log.push(`proxy ${id} ${proxy.username}`)
    },
    async *pages(metadata) {
      yield await api.list(metadata)
    },
    async list(metadata) {
      return [...sandboxes].filter(([, s]) => Object.entries(metadata).every(([k, v]) => s.metadata[k] === v)).map(([sandboxId, s]) => ({ sandboxId, metadata: s.metadata, state: 'running' as const, startedAt: new Date(clock) }))
    },
    async kill(id) {
      log.push(`kill ${id}`)
      killed.add(id)
      return sandboxes.delete(id)
    },
    async fork(id, o) {
      return Array.from({ length: o.count as number }, (_, i) => {
        if (i === 1) return new Error('no capacity')
        const fid = `fork${++n}`
        if (proxies.has(id)) proxies.set(fid, proxies.get(id)!)
        if (policy.has(id)) policy.add(fid)
        const copy = new Map([[fid, { metadata: sandboxes.get(id)!.metadata, opts: {} }], ...sandboxes])
        sandboxes.clear()
        for (const [k, v] of copy) sandboxes.set(k, v)
        return make(fid, `ftok-${n}`)
      })
    },
  }
  const cdpCalls: Array<{ host: string; token: string | undefined }> = []
  const resolveCdp = async (host: string, token: string | undefined) => {
    cdpCalls.push({ host, token })
    const id = host.replace(/^\d+-/, '').replace(/\.e2b\.app$/, '')
    return { wsEndpoint: `wss://${host}/devtools/browser/x${restarts.get(id) || ''}`, headers: trafficHeaders(token) }
  }
  const profiles = opts.profiles ?? new MemoryProfileStore()
  const mk = () => new E2BMachines({
    apiKey: 'k',
    api,
    resolveCdp,
    profiles,
    now: () => clock,
    sleep: async () => {},
    warn: (m) => void warnings.push(m),
    cookies: { read: async () => [{ name: 'sid', value: 'x' }], write: async (cdp, c) => void log.push(`cookies ${c.length} -> ${cdp.wsEndpoint.split('/').pop()}`) },
    ...(opts.proxy ? { egress: async (userId: string, fresh?: string, country?: string, anyNetwork?: boolean) => proxyFor(userId, country ?? 'IN', 'socks5h://user:pw@gate.example:7000', fresh, anyNetwork) } : {}),
    ...(opts.offline ? { offline: opts.offline } : {}),
    ...(opts.registry ? { registry: opts.registry } : {}),
    ...(opts.idleMs ? { idleMs: opts.idleMs } : {}),
    ...(opts.keepAliveMs ? { keepAliveMs: opts.keepAliveMs } : {}),
  })
  const machines = mk()
  return { api, log, sandboxes, cdpCalls, profiles, machines, mk, proxies, warnings, files, advance: (ms: number) => (clock += ms) }
}

const COOKIE_FILE = '/home/user/.config/impulse/chrome/impulse-cookies.json'

test('the first use creates a private, auto-pausing sandbox; later uses reconnect to it', async () => {
  const f = fakeE2B()
  const a = await f.machines.ensure('u1', 'browser')
  const b = await f.machines.ensure('u1', 'browser')
  assert.equal(a.sandboxId, b.sandboxId)
  assert.deepEqual(f.log, ['create impulse-browser sbx1', 'connect sbx1'])
  const o = f.sandboxes.get('sbx1')!.opts
  assert.deepEqual(o.lifecycle, { onTimeout: 'pause', autoResume: true })
  assert.deepEqual(o.network, { allowPublicTraffic: false, maskRequestHost: 'localhost:${PORT}' })
  assert.deepEqual(o.metadata, { app: 'impulse', userId: 'u1', kind: 'browser' })
  assert.match(o.idempotencyKey as string, /^impulse-browser-[0-9a-f]{32}-\d+$/)
})

test('two concurrent ensures for the same user make one sandbox', async () => {
  const f = fakeE2B()
  const [a, b] = await Promise.all([f.machines.ensure('u1', 'computer'), f.machines.ensure('u1', 'computer')])
  assert.equal(a.sandboxId, b.sandboxId)
  assert.equal(f.log.filter((l) => l.startsWith('create')).length, 1)
})

test('idempotency keys are valid, stable within a window, and differ by user, kind and what they replace', () => {
  const k = createKey('User_1', 'browser', 0)
  assert.match(k, /^[a-z0-9-]{1,255}$/)
  assert.equal(createKey('User_1', 'browser', 599_999), k)
  assert.notEqual(createKey('User_1', 'browser', 600_000), k)
  assert.notEqual(createKey('user_1', 'browser', 0), k)
  assert.notEqual(createKey('User_1', 'computer', 0), k)
  assert.notEqual(createKey('User_1', 'browser', 0, 'sbx1'), k, 'replacing a dead sandbox is a different create')
})

test('users and kinds get separate sandboxes, and the computer has no host mask', async () => {
  const f = fakeE2B()
  const ids = [
    (await f.machines.ensure('u1', 'browser')).sandboxId,
    (await f.machines.ensure('u1', 'computer')).sandboxId,
    (await f.machines.ensure('u2', 'browser')).sandboxId,
  ]
  assert.equal(new Set(ids).size, 3)
  assert.deepEqual(f.sandboxes.get(ids[1]!)!.opts.network, { allowPublicTraffic: false })
})

test('a browser lease carries the traffic token, also after a reconnect, and pauses on release', async () => {
  const f = fakeE2B()
  const first = await f.machines.browser('u1')
  assert.equal(first.primary, true)
  assert.equal(first.cdp.wsEndpoint, 'wss://9222-sbx1.e2b.app/devtools/browser/x')
  await first.release()
  await first.release()
  assert.equal(f.log.filter((l) => l === 'pause sbx1').length, 1, 'release is idempotent')
  const second = await f.machines.browser('u1')
  assert.equal(second.sandboxId, 'sbx1')
  // Two leases plus the cookie snapshot taken with the profile export.
  assert.deepEqual(f.cdpCalls.map((c) => c.token), ['tok-sbx1', 'tok-sbx1', 'tok-sbx1'], 'the stored token is used when connect returns none')
  await second.release()
})

test('a held lease keeps pushing the auto-pause back, and stops when released', async () => {
  const f = fakeE2B({ idleMs: 300, keepAliveMs: 20 })
  const lease = await f.machines.browser('u1')
  const kept = () => f.log.filter((l) => l === 'timeout sbx1 300').length
  // Waited for, not counted after a fixed time: on a loaded machine timers run late, and 90 ms saw only one.
  for (const until = Date.now() + 5000; kept() < 2 && Date.now() < until; ) await new Promise((r) => setTimeout(r, 10))
  const during = kept()
  assert.ok(during >= 2, `expected keep-alives while held, saw ${during}`)
  await lease.release()
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(kept(), during, 'no keep-alive after release')
})

test('only one lease on the primary browser at a time; forks are for parallel work', async () => {
  const f = fakeE2B()
  const first = await f.machines.browser('u1')
  await assert.rejects(f.machines.browser('u1'), /already leased; use forkBrowsers/)
  await first.release()
  await (await f.machines.browser('u1')).release()
})

test('the pinned primary is used even when a fork with the same metadata is listed first', async () => {
  const f = fakeE2B()
  const primary = await f.machines.browser('u1')
  const [fork] = await f.machines.forkBrowsers('u1', 1)
  assert.equal([...f.sandboxes.keys()][0], fork!.sandboxId, 'the fork is listed first')
  await primary.release()
  const again = await f.machines.browser('u1')
  assert.equal(again.sandboxId, primary.sandboxId)
  await again.release()
  await fork!.release()
})

test('a failed profile export is reported, and the sandbox still pauses', async () => {
  const f = fakeE2B({ exportFails: true })
  await (await f.machines.browser('u1')).release()
  assert.deepEqual(f.warnings, ['profile export failed for u1'])
  assert.ok(f.log.includes('pause sbx1'))
  assert.equal(await f.profiles.get('u1'), undefined)
})

test('releasing the primary exports its profile, at most once per interval', async () => {
  const f = fakeE2B()
  await (await f.machines.browser('u1')).release()
  const saved = await f.profiles.get('u1')
  assert.equal(new TextDecoder().decode(saved!.data), 'profile-of-sbx1')
  await (await f.machines.browser('u1')).release()
  const exports = () => f.log.filter((l) => l === 'run sbx1 /usr/local/bin/impulse-profile').length
  assert.equal(exports(), 1, 'not exported again within the interval')
  f.advance(7 * 60 * 60_000)
  await (await f.machines.browser('u1')).release()
  assert.equal(exports(), 2)
})

test('the live cookies saved with a profile do not stay on the sandbox after the export, nor after a restore', async () => {
  const left = (f: ReturnType<typeof fakeE2B>, id: string) => [...f.files.keys()].filter((k) => k.startsWith(`${id}:`)).map((k) => k.slice(id.length + 1))
  const f = fakeE2B()
  await (await f.machines.browser('u1')).release()
  assert.ok(f.log.includes(`write sbx1 ${COOKIE_FILE}`), 'the live cookies went into the profile')
  assert.equal(new TextDecoder().decode((await f.profiles.get('u1'))!.data), 'profile-of-sbx1')
  assert.deepEqual(left(f, 'sbx1'), [], 'neither the cookie file nor the archive is left behind')

  // An export that fails still takes the cookie file away.
  const failed = fakeE2B({ exportFails: true })
  await (await failed.machines.browser('u1')).release()
  assert.ok(failed.log.includes(`write sbx1 ${COOKIE_FILE}`))
  assert.deepEqual(left(failed, 'sbx1'), [])

  // A fresh browser gets the profile back: its cookies go into Chrome, and the file goes.
  await (await f.machines.ensure('u1', 'browser')).kill()
  const lease = await f.machines.browser('u1')
  assert.equal(lease.sandboxId, 'sbx2')
  assert.ok(f.log.some((l) => /^cookies 1 -> /.test(l)), 'the saved cookies were put back into Chrome')
  assert.ok(!left(f, 'sbx2').includes(COOKIE_FILE), 'and the file is gone')
  await lease.release()
})

test('a release reads only when the last profile was saved, never the profile itself', async () => {
  // Opening a saved profile downloads all of it and unseals it with KMS: a release only needs its time.
  let opened = 0
  class Counting extends MemoryProfileStore {
    override async get(userId: string) {
      opened++
      return super.get(userId)
    }
  }
  const f = fakeE2B({ profiles: new Counting() })
  const released = async () => {
    const lease = await f.machines.browser('u1')
    const before = opened
    await lease.release()
    return opened - before
  }
  assert.equal(await released(), 0, 'the first release, which exports, opened nothing')
  assert.ok(await f.profiles.get('u1'), 'it was exported')
  assert.equal(await released(), 0, 'nor did the next, which finds the copy recent enough')
  assert.equal(f.log.filter((l) => l === 'run sbx1 /usr/local/bin/impulse-profile').length, 1, 'not exported again within the interval')
})

test('when the primary is gone, a new one is made with a new key and the last profile restored', async () => {
  const f = fakeE2B()
  const first = await f.machines.browser('u1')
  await first.release()
  const firstKey = f.sandboxes.get('sbx1')!.opts.idempotencyKey
  const sbx1 = await f.machines.ensure('u1', 'browser')
  await sbx1.kill()
  const lease = await f.machines.browser('u1')
  assert.equal(lease.sandboxId, 'sbx2')
  assert.notEqual(f.sandboxes.get('sbx2')!.opts.idempotencyKey, firstKey, 'not answered with the dead sandbox')
  assert.ok(f.log.includes('write sbx2 /tmp/impulse-profile.tgz'))
  assert.ok(f.log.includes('run sbx2 /usr/local/bin/impulse-profile'), 'the profile is imported by the template script')
  await lease.release()
})

test('a snapshot that cannot resume with memory is cold-booted and Chrome restarted', async () => {
  const flagged = fakeE2B({ unresponsive: new Set(['sbx1']) })
  await flagged.machines.ensure('u1', 'browser')
  await flagged.machines.ensure('u1', 'browser')
  assert.ok(flagged.log.includes('connect sbx1 reboot'))
  assert.ok(flagged.log.includes('run sbx1 bg /usr/local/bin/impulse-browser-start'))

  const refused = fakeE2B({ connectThrows: new Set(['sbx1']) })
  await refused.machines.ensure('u1', 'computer')
  await refused.machines.ensure('u1', 'computer')
  assert.ok(refused.log.includes('connect sbx1 reboot'))
  assert.ok(!refused.log.some((l) => l.includes('impulse-browser-start')), 'no Chrome to start on a computer')
})

test('the SDK\'s own refusal of such a snapshot is known by its name, whatever its message says', async () => {
  // Unflagged in the listing, refused on connect: without the cold boot the person could never use it again.
  const f = fakeE2B({ sdkRefuses: new Set(['sbx1']) })
  await f.machines.ensure('u1', 'browser')
  await f.machines.ensure('u1', 'browser')
  assert.ok(f.log.includes('connect sbx1 reboot'))
  assert.ok(f.log.includes('run sbx1 bg /usr/local/bin/impulse-browser-start'))
})

test('forks are throwaway copies: killed on release, capped at five browsers per user', async () => {
  const f = fakeE2B()
  const leases = await f.machines.forkBrowsers('u1', 3)
  assert.equal(leases.length, 2, 'the fork that failed is skipped, the rest are used')
  assert.ok(leases.every((l) => !l.primary))
  await assert.rejects(f.machines.forkBrowsers('u1', 3), /5 browsers at once/)
  await leases[0]!.release()
  assert.ok(f.log.includes(`kill ${leases[0]!.sandboxId}`))
  assert.ok(!f.log.some((l) => l.startsWith('pause')), 'a fork is never paused')
  assert.ok(!f.log.some((l) => l.startsWith(`run ${leases[0]!.sandboxId} /usr/local/bin/impulse-profile`)), 'a fork never exports a profile')
  const more = await f.machines.forkBrowsers('u1', 1)
  for (const l of [...more, leases[1]!]) await l.release()
})

test('each fork is recorded with its person, so deleting their account finds it', async () => {
  const rows: Array<[string, string, string | undefined]> = []
  class Recording extends MemorySandboxRegistry {
    override async setToken(id: string, token: string, userId?: string) {
      rows.push([id, token, userId])
      await super.setToken(id, token)
    }
  }
  const f = fakeE2B({ registry: new Recording() })
  const [fork] = await f.machines.forkBrowsers('u1', 1)
  assert.deepEqual(rows.find(([id]) => id === fork!.sandboxId), [fork!.sandboxId, `ftok-${fork!.sandboxId.slice(4)}`, 'u1'])
  await fork!.release()
})

test('user ids that could not be metadata are refused', async () => {
  const f = fakeE2B()
  await assert.rejects(f.machines.ensure('a b', 'browser'), /bad user id/)
  await assert.rejects(f.machines.ensure('', 'computer'), /bad user id/)
})

test('an address is held for half an hour, not a day, and a browser can move to a fresh one, keeping its sign-ins', async () => {
  delete process.env.IMPULSE_EGRESS_MINUTES
  const p = proxyFor('user-1', 'IN', 'socks5h://user:pw@gate.example:7000')!
  assert.equal(p.username, 'user-country-in-session-user1-sessionduration-30')
  assert.equal(proxyFor('user-1', 'IN', 'socks5h://user:pw@gate.example:7000', 'abc')!.username, 'user-country-in-session-user1abc-sessionduration-30', 'a fresh address is a different session')
  assert.equal(proxyFor('user-1', 'IN', ''), undefined, 'no proxy configured, none used')

  const { machines, log, sandboxes, advance } = fakeE2B({ proxy: true })
  const lease = await machines.browser('u1')
  assert.match(String((sandboxes.get(lease.sandboxId)!.opts.network as { egressProxy: { username: string } }).egressProxy.username), /-session-u1-sessionduration-30$/)
  advance(1000)
  const was = lease.cdp.wsEndpoint
  assert.deepEqual(await lease.freshAddress(), { moved: true, country: 'IN' })
  assert.notEqual(lease.cdp.wsEndpoint, was, 'Chrome was restarted, ending connections on the old address, and is found again')
  assert.match(log.at(-1)!, /^cookies 1 -> x2$/, 'its live cookies were put back into the new Chrome')
  const moved = log.filter((l) => l.startsWith('proxy '))
  assert.equal(moved.length, 1)
  assert.match(moved[0]!, new RegExp(`^proxy ${lease.sandboxId} user-country-in-session-u1[a-z0-9]+-sessionduration-30$`))
  assert.ok(!log.some((l) => l.startsWith('create ') && log.indexOf(l) > log.indexOf(moved[0]!)), 'the browser was not recreated')
  await lease.release()
})

test('a browser that goes through a proxy is made to send nothing around it, before it is leased', async () => {
  const policy = JSON.parse(CHROME_POLICY)
  assert.deepEqual([policy.QuicAllowed, policy.WebRtcIPHandlingPolicy], [false, 'disable_non_proxied_udp'])
  // Names are looked up through the proxy too (from the country the browser is in), never by the sandbox's
  // own resolver in the US: MakeMyTrip refuses a browser that reaches its US servers from an Indian address.
  assert.equal(policy.DnsOverHttpsMode, 'secure', 'no falling back to the sandbox resolver')
  assert.deepEqual(policy.DnsOverHttpsTemplates.split(' '), ['https://dns.google/dns-query{?dns}', 'https://cloudflare-dns.com/dns-query{?dns}'])
  assert.deepEqual(Object.keys(policy).sort(), ['DnsOverHttpsMode', 'DnsOverHttpsTemplates', 'QuicAllowed', 'WebRtcIPHandlingPolicy'])
  const withProxy = fakeE2B({ proxy: true })
  const lease = await withProxy.machines.browser('u1')
  const runs = withProxy.log.filter((l) => l.startsWith(`run ${lease.sandboxId}`))
  assert.ok(runs.some((l) => l.endsWith(' f=/etc/opt/chrome/policies/managed/impulse.json;')), `the policy is put in place: ${runs.join(' | ')}`)
  assert.ok(withProxy.log.includes('cookies 1 -> x1'), 'the restart that applies it carries the cookies over, so a just-restored sign-in is not lost')
  assert.match(lease.cdp.wsEndpoint, /x1$/, 'the lease points at the restarted Chrome')
  await lease.release()
  // The policy is there now: the next lease restarts nothing.
  const again = await withProxy.machines.browser('u1')
  assert.equal(withProxy.log.filter((l) => l.startsWith('restart ')).length, 1)
  await again.release()
  const without = fakeE2B()
  const plain = await without.machines.browser('u1')
  assert.ok(!without.log.some((l) => l.includes('impulse.json')), 'no proxy, nothing to protect')
  await plain.release()
})

test('a task can move the browser to the country a site serves; a resumed task stays there; a new task starts back home', async () => {
  const f = fakeE2B({ proxy: true })
  const moves = () => f.log.filter((l) => l.startsWith('proxy '))
  const first = await f.machines.browser('u1')
  assert.deepEqual([first.country, first.home], ['IN', 'IN'])
  f.advance(1000)
  assert.deepEqual(await first.freshAddress('US'), { moved: true, country: 'US' })
  assert.match(moves().at(-1)!, /-country-us-session-u1[a-z0-9]+-/)
  assert.equal(first.country, 'US')
  await first.release()

  // The task paused for the person's answer and is resumed: by a new process, as after a deploy. The browser
  // is still in the US, on the page it was waiting on: no move, no restart.
  const before = [moves().length, f.log.filter((l) => l.startsWith('restart ')).length]
  const resumed = await f.mk().browser('u1', { keepCountry: true })
  assert.deepEqual([resumed.country, resumed.home], ['US', 'IN'])
  assert.deepEqual([moves().length, f.log.filter((l) => l.startsWith('restart ')).length], before)
  await resumed.release()

  // A new task: back home, also from a new process, which only knows what the sandbox itself says.
  f.advance(1000)
  const next = await f.mk().browser('u1')
  assert.equal(moves().length, before[0]! + 1, 'moved once')
  assert.match(moves().at(-1)!, /-country-in-session-/)
  assert.equal(next.country, 'IN')
  await next.release()
  // Already home: no move.
  await (await f.machines.browser('u1')).release()
  assert.equal(moves().length, before[0]! + 1)
})

test('a move is checked before the browser is put on it, and a bad one leaves the browser online where it was', async () => {
  // Not a country: nothing is sent to the proxy, which would leave the browser with no internet.
  const f = fakeE2B({ proxy: true })
  const lease = await f.machines.browser('u1')
  const n = f.log.filter((l) => l.startsWith('proxy ')).length
  assert.deepEqual(await lease.freshAddress('ZZ'), { moved: false, country: 'IN', why: '"ZZ" is not a country code' })
  assert.deepEqual(await lease.freshAddress('India'), { moved: false, country: 'IN', why: '"India" is not a country code' })
  assert.equal(f.log.filter((l) => l.startsWith('proxy ')).length, n)
  f.advance(1000)
  assert.deepEqual(await lease.freshAddress('uk'), { moved: true, country: 'GB' }, 'UK is taken as GB')
  await lease.release()

  // A real country where no address works: three are tried, then the browser goes back to its own country.
  const g = fakeE2B({ proxy: true, exit: (name) => ({ alive: !/-country-jp-/.test(name), country: 'IN' }) })
  const l2 = await g.machines.browser('u1')
  const restarts = g.log.filter((l) => l.startsWith('restart ')).length
  g.advance(1000)
  assert.deepEqual(await l2.freshAddress('JP'), { moved: false, country: 'IN', why: 'no working address could be had in JP' })
  assert.match(g.proxies.get(l2.sandboxId)!, /-country-in-session-u1[a-z0-9]+b-/, 'back online in India, on a fresh address')
  assert.equal(g.log.filter((l) => l.startsWith('restart ')).length, restarts, 'Chrome was not restarted for a move that did not happen')
  assert.equal(l2.country, 'IN')
  await l2.release()
})

test('a second task running alongside one that is abroad starts in the person\'s own country', async () => {
  const f = fakeE2B({ proxy: true })
  const first = await f.machines.browser('u1')
  f.advance(1000)
  await first.freshAddress('US')
  f.advance(1000)
  const [fork] = await f.machines.forkBrowsers('u1', 1)
  assert.equal(fork!.country, 'IN')
  assert.match(f.proxies.get(fork!.sandboxId)!, /-country-in-/)
  assert.match(f.proxies.get(first.sandboxId)!, /-country-us-/, 'the first task is not disturbed')
  await fork!.release()
  await first.release()
})

test('country codes are checked before they reach the proxy', async () => {
  const { countryCode, countryOfProxy } = await import('./e2b.ts')
  assert.deepEqual(['in', 'US', ' gb ', 'UK', 'ae'].map(countryCode), ['IN', 'US', 'GB', 'GB', 'AE'])
  assert.deepEqual(['ZZ', 'India', '', 'U', 'USA', null, undefined].map(countryCode), Array(7).fill(undefined))
  assert.equal(countryOfProxy('user-abc-country-in-session-x-sessionduration-30'), 'IN')
  assert.equal(countryOfProxy('plain-user'), undefined)
  assert.equal(countryOfProxy(undefined), undefined)
})

test('a dead address is replaced before the browser is handed over; a working one is left alone', async () => {
  // The address the proxy hands out under this person's usual session name is dead, as one was for a day.
  const dead = fakeE2B({ proxy: true, exit: (name) => ({ alive: !/-session-u1-/.test(name), country: 'IN' }) })
  const lease = await dead.machines.browser('u1')
  const moves = dead.log.filter((l) => l.startsWith('proxy '))
  assert.equal(moves.length, 1, 'one fresh address was enough')
  assert.match(moves[0]!, /^proxy sbx1 user-country-in-session-u1[a-z0-9]+-sessionduration-30$/)
  assert.ok(dead.warnings.some((w) => /is dead; taking a fresh one/.test(w)))
  await lease.release()

  const fine = fakeE2B({ proxy: true })
  await (await fine.machines.browser('u1')).release()
  assert.equal(fine.log.filter((l) => l.startsWith('proxy ')).length, 0)
  assert.equal(fine.warnings.length, 0)
})

test('an address in the wrong country is replaced; a check that cannot tell changes nothing', async () => {
  let n = 0
  const wrong = fakeE2B({ proxy: true, exit: () => ({ alive: true, country: n++ === 0 ? 'US' : 'IN' }) })
  const sbx = await wrong.machines.ensure('u1', 'browser')
  assert.deepEqual(await wrong.machines.workingAddress('u1', sbx, 'in'), { alive: true, country: 'IN', timeZone: 'Asia/Kolkata', ip: '1.2.3.4' })
  assert.equal(wrong.log.filter((l) => l.startsWith('proxy ')).length, 1)

  // The check's sites answer but don't say where the address is: nothing to act on.
  const silent = fakeE2B({ proxy: true, exit: () => ({ alive: true }) })
  await silent.machines.workingAddress('u1', await silent.machines.ensure('u1', 'browser'), 'IN')
  assert.equal(silent.log.filter((l) => l.startsWith('proxy ')).length, 0)

  // The check itself cannot run: the browser is used as it is, and the lease still succeeds.
  const broken = fakeE2B({ proxy: true, exit: () => 'broken' })
  await (await broken.machines.browser('u1')).release()
  assert.equal(broken.log.filter((l) => l.startsWith('proxy ')).length, 0)
  assert.ok(broken.warnings.some((w) => /could not check the address/.test(w)))
})

test('when no address works, the browser is handed over marked offline and the owner is told; it comes back by itself', async () => {
  let up = false
  const told: string[] = []
  const none = fakeE2B({ proxy: true, exit: () => ({ alive: up }), offline: (u: string) => told.push(u) })
  const lease = await none.machines.browser('u1')
  assert.equal(none.log.filter((l) => l.startsWith('proxy ')).length, 3, 'three fresh addresses, from the home networks and then the whole pool')
  assert.ok(none.warnings.some((w) => /no working address found for u1; the sandbox is offline/.test(w)))
  assert.equal(lease.offline!(), true, 'whoever uses it can see nothing will load')
  assert.deepEqual(told, ['u1'])
  // The proxy is back: the next check clears it.
  up = true
  await lease.checkAddress()
  assert.equal(lease.offline!(), false)
  await lease.release()

  // The third fresh address is the one that works: not offline, nobody is told.
  let n = 0
  const late = fakeE2B({ proxy: true, exit: () => ({ alive: ++n > 3 }), offline: (u: string) => told.push(`late ${u}`) })
  const l2 = await late.machines.browser('u1')
  assert.equal(l2.offline!(), false)
  assert.deepEqual(told, ['u1'])
  await l2.release()

  // An address in the wrong country is not an offline browser.
  const abroad = fakeE2B({ proxy: true, exit: () => ({ alive: true, country: 'US' }), offline: (u: string) => told.push(`abroad ${u}`) })
  const l3 = await abroad.machines.browser('u1')
  assert.equal(l3.offline!(), false)
  assert.deepEqual(told, ['u1'])
  await l3.release()
})

test('the computer\'s address is checked now and then, not on every command', async () => {
  const f = fakeE2B({ proxy: true, exit: (name) => ({ alive: !/-session-u1-/.test(name), country: 'IN' }) })
  await f.machines.exec('u1', 'echo one')
  await f.machines.exec('u1', 'echo two')
  assert.equal(f.log.filter((l) => l.includes(' cd')).length, 2, 'checked once, found dead, checked the fresh one')
  assert.equal(f.log.filter((l) => l.startsWith('proxy ')).length, 1)
  f.advance(11 * 60_000)
  await f.machines.exec('u1', 'echo three')
  assert.equal(f.log.filter((l) => l.includes(' cd')).length, 3)
})

test('the address check\'s output is read whatever the sites answered', async () => {
  const { parseExit } = await import('./e2b.ts')
  assert.deepEqual(parseExit('codes 0 0 0 \n@@\n{"ip":"1.1.1.1","country":"IN","timezone":"Asia/Kolkata"}\n@@\n{"country":{"code":"IN"}}'), { alive: true, country: 'IN', timeZone: 'Asia/Kolkata', ip: '1.1.1.1' })
  assert.deepEqual(parseExit('codes 28 0 35 \n@@\n\n@@\n{"proxy":{"ip":"2.2.2.2"},"country":{"code":"gb"},"city":{"time_zone":"Europe/London"}}'), { alive: true, country: 'GB', timeZone: 'Europe/London', ip: '2.2.2.2' })
  assert.deepEqual(parseExit('codes 0 28 28 \n@@\n{"error":{"title":"Rate limit exceeded"}}\n@@\n'), { alive: true }, 'reachable, but it did not say where')
  assert.deepEqual(parseExit('codes 35 35 35 \n@@\n\n@@\n'), { alive: false })
  assert.deepEqual(parseExit(''), { alive: true }, 'a check that printed nothing is not evidence of a dead address')
})

test('a person\'s home country is the one on their account, else their phone number\'s, else the US', () => {
  assert.equal(homeCountry({ country: 'in', phone: '+12025550100' }), 'IN', 'the account wins: someone living in India with a US number')
  assert.equal(homeCountry({ country: 'UK' }), 'GB')
  assert.equal(homeCountry({ country: null, phone: '+919800000100' }), 'IN')
  assert.equal(homeCountry({ phone: '+447400123456' }), 'GB')
  assert.equal(homeCountry({ phone: '+447911123456' }), 'GB', 'a Guernsey number counts as the UK')
  assert.equal(homeCountry({ phone: '+971501234567' }), 'AE')
  assert.equal(homeCountry({ country: '', phone: 'not a number' }), 'US')
  assert.equal(homeCountry(undefined), 'US')
  assert.match(proxyFor('u1', 'UK', 'socks5h://user:pw@gate.example:7000')!.username!, /-country-gb-/)
})

test('Indian addresses come from Jio and Airtel; other countries, and the fallback, use the whole pool', async () => {
  const { countryOfProxy } = await import('./e2b.ts')
  const base = 'socks5h://user:pw@gate.example:7000'
  delete process.env.IMPULSE_EGRESS_NETWORKS
  try {
    assert.deepEqual(homeNetworks(), { IN: [55836, 24560] })
    const name = (id: string, fresh = '', any = false) => proxyFor(id, 'IN', base, fresh, any)!.username!
    // A network is asked for in place of the country (the provider ignores it when given both).
    assert.match(name('user-1'), /^user-asn-(55836|24560)-session-user1-sessionduration-30$/)
    assert.equal(name('user-1'), name('user-1'), 'the same person stays on the same network')
    const seen = new Set(Array.from({ length: 40 }, (_, i) => name('user-1', `f${i}`).match(/-asn-(\d+)-/)![1]!))
    assert.deepEqual([...seen].sort(), ['24560', '55836'], 'fresh addresses use both networks')
    // The country is still known from the name, which is how a browser's whereabouts are read back.
    assert.equal(countryOfProxy(name('user-1')), 'IN')
    assert.equal(countryOfNetwork(55836), 'IN')
    assert.equal(countryOfProxy('user-asn-64999-session-x-sessionduration-30'), undefined)
    // When those networks keep failing, the whole pool; and other countries as before.
    assert.equal(name('user-1', 'abc', true), 'user-country-in-session-user1abc-sessionduration-30')
    assert.equal(proxyFor('user-1', 'US', base)!.username, 'user-country-us-session-user1-sessionduration-30')
    process.env.IMPULSE_EGRESS_NETWORKS = 'IN:55836;GB:2856, 5089;XX:abc'
    assert.deepEqual(homeNetworks(), { IN: [55836], GB: [2856, 5089] })
    assert.match(proxyFor('u', 'UK', base)!.username!, /^user-asn-(2856|5089)-/)
  } finally {
    process.env.IMPULSE_EGRESS_NETWORKS = ''
  }
})

test('a dead address is replaced from the home networks first, then from the whole pool', async () => {
  delete process.env.IMPULSE_EGRESS_NETWORKS
  try {
    const none = fakeE2B({ proxy: true, exit: () => ({ alive: false }) })
    const lease = await none.machines.browser('u1')
    const moves = none.log.filter((l) => l.startsWith(`proxy ${lease.sandboxId} `)).map((l) => l.split(' ')[2]!.replace(/-session-.*/, ''))
    assert.deepEqual(moves.map((m) => m.replace(/asn-\d+/, 'asn')), ['user-asn', 'user-country-in', 'user-country-in'], 'trouble on one network cannot leave them with no address')
    await lease.release()
  } finally {
    process.env.IMPULSE_EGRESS_NETWORKS = ''
  }
})

test('a command on the computer first pushes the sandbox\'s deadline past its end, and a failed one is a result', async () => {
  const { CommandExitError } = await import('e2b')
  const log: string[] = []
  const sbx = {
    sandboxId: 'pc1',
    setTimeout: async (ms: number) => void log.push(`timeout ${ms}`),
    commands: {
      run: async (cmd: string, o?: { timeoutMs?: number }) => {
        log.push(`run ${cmd} ${o?.timeoutMs}`)
        // As the SDK reports a command that exits non-zero: it throws, carrying what the command printed.
        if (cmd === 'false') throw new CommandExitError({ exitCode: 3, stdout: 'partial', stderr: 'no such file', error: 'exit status 3' })
        if (cmd === 'lost') throw new Error('sandbox not reachable')
        return { stdout: 'ok', stderr: '', exitCode: 0 }
      },
    },
  } as unknown as SandboxLike
  const { machines } = fakeE2B({ idleMs: 10 * 60_000 })
  // A long download: the sandbox stays up for the whole of it and a minute more, not just its idle ten minutes.
  assert.deepEqual(await machines.run(sbx, 'yt-dlp x', { timeoutMs: 20 * 60_000 }), { stdout: 'ok', stderr: '', exitCode: 0 })
  assert.deepEqual(log.splice(0), [`timeout ${21 * 60_000}`, `run yt-dlp x ${20 * 60_000}`], 'the deadline is pushed first')
  // A short one right after does not cut that deadline back under the download.
  await machines.run(sbx, 'ls')
  assert.ok(Number(log[0]!.split(' ')[1]) >= 21 * 60_000 - 1000, log[0])
  log.length = 0
  assert.deepEqual(await machines.run(sbx, 'false'), { stdout: 'partial', stderr: 'no such file', exitCode: 3 })
  await assert.rejects(machines.run(sbx, 'lost'), /not reachable/, 'a computer that cannot be reached is not a result')
})

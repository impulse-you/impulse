import { test } from 'node:test'
import assert from 'node:assert/strict'
import { E2BMachines, MemoryProfileStore, createKey, type FoundSandbox, type SandboxApi, type SandboxLike } from './e2b.ts'
import { trafficHeaders } from './cdp.ts'
import { proxyFor } from './egress.ts'

// A stand-in for E2B that records what was asked of it.
function fakeE2B(opts: { proxy?: boolean; exit?: (proxyUsername: string) => { alive: boolean; country?: string } | 'broken'; unresponsive?: Set<string>; connectThrows?: Set<string>; idleMs?: number; keepAliveMs?: number; exportFails?: boolean } = {}) {
  const log: string[] = []
  const sandboxes = new Map<string, { metadata: Record<string, string>; opts: Record<string, unknown> }>()
  const files = new Map<string, Uint8Array>()
  const killed = new Set<string>()
  /** The proxy username each sandbox goes online through. */
  const proxies = new Map<string, string>()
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
    async setProxy(id, proxy) {
      proxies.set(id, proxy.username ?? '')
      log.push(`proxy ${id} ${proxy.username}`)
    },
    async fork(id, o) {
      return Array.from({ length: o.count as number }, (_, i) => {
        if (i === 1) return new Error('no capacity')
        const fid = `fork${++n}`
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
    return { wsEndpoint: `wss://${host}/devtools/browser/x`, headers: trafficHeaders(token) }
  }
  const profiles = new MemoryProfileStore()
  const machines = new E2BMachines({
    apiKey: 'k',
    api,
    resolveCdp,
    profiles,
    now: () => clock,
    warn: (m) => void warnings.push(m),
    cookies: { read: async () => [{ name: 'sid', value: 'x' }], write: async () => {} },
    ...(opts.proxy ? { egress: async (userId: string, fresh?: string, country?: string) => proxyFor(userId, country ?? 'IN', 'socks5h://user:pw@gate.example:7000', fresh) } : {}),
    ...(opts.idleMs ? { idleMs: opts.idleMs } : {}),
    ...(opts.keepAliveMs ? { keepAliveMs: opts.keepAliveMs } : {}),
  })
  return { api, log, sandboxes, cdpCalls, profiles, machines, warnings, advance: (ms: number) => (clock += ms) }
}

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
  await new Promise((r) => setTimeout(r, 90))
  const during = f.log.filter((l) => l === 'timeout sbx1 300').length
  assert.ok(during >= 2, `expected keep-alives while held, saw ${during}`)
  await lease.release()
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(f.log.filter((l) => l === 'timeout sbx1 300').length, during, 'no keep-alive after release')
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

test('user ids that could not be metadata are refused', async () => {
  const f = fakeE2B()
  await assert.rejects(f.machines.ensure('a b', 'browser'), /bad user id/)
  await assert.rejects(f.machines.ensure('', 'computer'), /bad user id/)
})

test('an address is held for half an hour, not a day, and a browser can move to a fresh one without a restart', async () => {
  delete process.env.IMPULSE_EGRESS_MINUTES
  const p = proxyFor('user-1', 'IN', 'socks5h://user:pw@gate.example:7000')!
  assert.equal(p.username, 'user-country-in-session-user1-sessionduration-30')
  assert.equal(proxyFor('user-1', 'IN', 'socks5h://user:pw@gate.example:7000', 'abc')!.username, 'user-country-in-session-user1abc-sessionduration-30', 'a fresh address is a different session')
  assert.equal(proxyFor('user-1', 'IN', ''), undefined, 'no proxy configured, none used')

  const { machines, log, sandboxes, advance } = fakeE2B({ proxy: true })
  const lease = await machines.browser('u1')
  assert.match(String((sandboxes.get(lease.sandboxId)!.opts.network as { egressProxy: { username: string } }).egressProxy.username), /-session-u1-sessionduration-30$/)
  advance(1000)
  assert.equal(await lease.freshAddress(), true)
  assert.ok(log.some((l) => l.startsWith(`run ${lease.sandboxId} pkill`)), 'Chrome is restarted, ending connections on the old address')
  const moved = log.filter((l) => l.startsWith('proxy '))
  assert.equal(moved.length, 1)
  assert.match(moved[0]!, new RegExp(`^proxy ${lease.sandboxId} user-country-in-session-u1[a-z0-9]+-sessionduration-30$`))
  assert.ok(!log.some((l) => l.startsWith('create ') && log.indexOf(l) > log.indexOf(moved[0]!)), 'the browser was not recreated')
  await lease.release()
})

test('a browser that goes through a proxy is made to send nothing around it, before it is leased', async () => {
  const { CHROME_POLICY } = await import('./e2b.ts')
  assert.deepEqual(JSON.parse(CHROME_POLICY), { QuicAllowed: false, WebRtcIPHandlingPolicy: 'disable_non_proxied_udp' })
  const withProxy = fakeE2B({ proxy: true })
  const lease = await withProxy.machines.browser('u1')
  const runs = withProxy.log.filter((l) => l.startsWith(`run ${lease.sandboxId}`))
  assert.ok(runs.some((l) => l.endsWith(' f=/etc/opt/chrome/policies/managed/impulse.json;')), `the policy is put in place: ${runs.join(' | ')}`)
  await lease.release()
  const without = fakeE2B()
  const plain = await without.machines.browser('u1')
  assert.ok(!without.log.some((l) => l.includes('impulse.json')), 'no proxy, nothing to protect')
  await plain.release()
})

test('a task can move the browser to the country a site serves, and the next task starts back home', async () => {
  const { machines, log, advance } = fakeE2B({ proxy: true })
  const first = await machines.browser('u1')
  advance(1000)
  assert.equal(await first.freshAddress('US'), true)
  assert.match(log.filter((l) => l.startsWith('proxy ')).at(-1)!, /-country-us-session-u1[a-z0-9]+-/)
  await first.release()
  const before = log.filter((l) => l.startsWith('proxy ')).length
  advance(1000)
  const next = await machines.browser('u1')
  const moves = log.filter((l) => l.startsWith('proxy ')).slice(before)
  assert.equal(moves.length, 1, 'moved once, back home')
  assert.match(moves[0]!, /-country-in-session-/)
  await next.release()
  // Already home: no move.
  const third = await machines.browser('u1')
  assert.equal(log.filter((l) => l.startsWith('proxy ')).length, before + 1)
  await third.release()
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

test('when no address works, three are tried and the browser is still handed over', async () => {
  const none = fakeE2B({ proxy: true, exit: () => ({ alive: false }) })
  const lease = await none.machines.browser('u1')
  assert.equal(none.log.filter((l) => l.startsWith('proxy ')).length, 3)
  assert.ok(none.warnings.some((w) => /no working address found/.test(w)))
  await lease.release()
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


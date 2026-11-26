import { test } from 'node:test'
import assert from 'node:assert/strict'
import { E2BMachines, MemoryProfileStore, createKey, type FoundSandbox, type SandboxApi, type SandboxLike } from './e2b.ts'
import { trafficHeaders } from './cdp.ts'

// A stand-in for E2B that records what was asked of it.
function fakeE2B(opts: { unresponsive?: Set<string>; connectThrows?: Set<string>; idleMs?: number; keepAliveMs?: number; exportFails?: boolean } = {}) {
  const log: string[] = []
  const sandboxes = new Map<string, { metadata: Record<string, string>; opts: Record<string, unknown> }>()
  const files = new Map<string, Uint8Array>()
  const killed = new Set<string>()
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

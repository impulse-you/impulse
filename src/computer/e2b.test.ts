import { test } from 'node:test'
import assert from 'node:assert/strict'
import { E2BMachines, MemoryProfileStore, createKey, type FoundSandbox, type SandboxApi, type SandboxLike } from './e2b.ts'
import { trafficHeaders } from './cdp.ts'

// A stand-in for E2B that records what was asked of it.
function fakeE2B(opts: { unresponsive?: Set<string>; connectThrows?: Set<string>; idleMs?: number; keepAliveMs?: number } = {}) {
  const log: string[] = []
  const sandboxes = new Map<string, { metadata: Record<string, string>; opts: Record<string, unknown> }>()
  const files = new Map<string, Uint8Array>()
  let n = 0
  let clock = 1_000_000
  const make = (id: string, token: string | undefined): SandboxLike => ({
    sandboxId: id,
    ...(token ? { trafficAccessToken: token } : {}),
    getHost: (port) => `${port}-${id}.e2b.app`,
    pause: async () => (log.push(`pause ${id}`), true),
    kill: async () => (log.push(`kill ${id}`), true),
    setTimeout: async (ms) => void log.push(`timeout ${id} ${ms}`),
    commands: {
      run: async (cmd, o) => {
        log.push(`run ${id}${o?.background ? ' bg' : ''} ${cmd.split(' ')[0]}`)
        if (cmd.startsWith('tar -C')) files.set(`${id}:/tmp/impulse-profile.tgz`, new TextEncoder().encode(`profile-of-${id}`))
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
      if (opts.connectThrows?.has(id) && o.onResume !== 'reboot') {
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
    async fork(_id, o) {
      return Array.from({ length: o.count as number }, (_, i) => (i === 1 ? new Error('no capacity') : make(`fork${++n}`, `ftok-${n}`)))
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
    ...(opts.idleMs ? { idleMs: opts.idleMs } : {}),
    ...(opts.keepAliveMs ? { keepAliveMs: opts.keepAliveMs } : {}),
  })
  return { api, log, sandboxes, cdpCalls, profiles, machines, advance: (ms: number) => (clock += ms), forget: (id: string) => sandboxes.delete(id) }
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

test('idempotency keys are valid, stable within a window, and differ by user and kind', () => {
  const k = createKey('User_1', 'browser', 0)
  assert.match(k, /^[a-z0-9-]{1,255}$/)
  assert.equal(createKey('User_1', 'browser', 599_999), k)
  assert.notEqual(createKey('User_1', 'browser', 600_000), k)
  assert.notEqual(createKey('user_1', 'browser', 0), k)
  assert.notEqual(createKey('User_1', 'computer', 0), k)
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
  assert.deepEqual(f.cdpCalls.map((c) => c.token), ['tok-sbx1', 'tok-sbx1'], 'the stored token is used when connect returns none')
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

test('releasing the primary exports its profile, at most once per interval', async () => {
  const f = fakeE2B()
  await (await f.machines.browser('u1')).release()
  const saved = await f.profiles.get('u1')
  assert.equal(new TextDecoder().decode(saved!.data), 'profile-of-sbx1')
  await (await f.machines.browser('u1')).release()
  assert.equal(f.log.filter((l) => l.startsWith('run sbx1 tar')).length, 1, 'not exported again within the interval')
  f.advance(7 * 60 * 60_000)
  await (await f.machines.browser('u1')).release()
  assert.equal(f.log.filter((l) => l.startsWith('run sbx1 tar')).length, 2)
})

test('a fresh browser sandbox gets the last exported profile back', async () => {
  const f = fakeE2B()
  await (await f.machines.browser('u1')).release()
  f.forget('sbx1') // the old sandbox is gone, or replaced by a new template
  const lease = await f.machines.browser('u1')
  assert.equal(lease.sandboxId, 'sbx2')
  assert.ok(f.log.includes('write sbx2 /tmp/impulse-profile.tgz'))
  assert.ok(f.log.some((l) => l.startsWith('run sbx2 pkill')), 'Chrome is stopped and the profile swapped')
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
  assert.ok(!f.log.some((l) => l.startsWith(`run ${leases[0]!.sandboxId} tar`)), 'a fork never exports a profile')
  const more = await f.machines.forkBrowsers('u1', 1)
  for (const l of [...more, leases[1]!]) await l.release()
})

test('user ids that could not be metadata are refused', async () => {
  const f = fakeE2B()
  await assert.rejects(f.machines.ensure('a b', 'browser'), /bad user id/)
  await assert.rejects(f.machines.ensure('', 'computer'), /bad user id/)
})

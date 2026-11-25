import { test } from 'node:test'
import assert from 'node:assert/strict'
import { E2BMachines, type SandboxApi, type SandboxLike } from './e2b.ts'
import { trafficHeaders } from './cdp.ts'

// A stand-in for E2B that records what was asked of it.
function fakeE2B() {
  const log: string[] = []
  const sandboxes = new Map<string, { metadata: Record<string, string>; opts: Record<string, unknown> }>()
  let n = 0
  const make = (token: string | undefined): SandboxLike => {
    const id = `sbx${++n}`
    return {
      sandboxId: id,
      ...(token ? { trafficAccessToken: token } : {}),
      getHost: (port) => `${port}-${id}.e2b.app`,
      pause: async () => (log.push(`pause ${id}`), true),
      kill: async () => (log.push(`kill ${id}`), true),
      commands: { run: async (cmd) => (log.push(`run ${id} ${cmd}`), { stdout: 'ok', stderr: '', exitCode: 0 }) },
    }
  }
  const api: SandboxApi = {
    async create(template, opts) {
      const s = make(`tok-${n + 1}`)
      sandboxes.set(s.sandboxId, { metadata: opts.metadata as Record<string, string>, opts })
      log.push(`create ${template} ${s.sandboxId}`)
      return s
    },
    // A reconnect hands back no token, the case the token store exists for.
    async connect(id) {
      log.push(`connect ${id}`)
      return { ...make(undefined), sandboxId: id, getHost: (port: number) => `${port}-${id}.e2b.app` }
    },
    async find(metadata) {
      return [...sandboxes]
        .filter(([, s]) => Object.entries(metadata).every(([k, v]) => s.metadata[k] === v))
        .map(([sandboxId]) => ({ sandboxId }))
    },
    async fork(_id, opts) {
      return Array.from({ length: opts.count as number }, (_, i) => (i === 1 ? new Error('no capacity') : make(`ftok-${i}`)))
    },
  }
  const cdpCalls: Array<{ host: string; token: string | undefined }> = []
  const resolveCdp = async (host: string, token: string | undefined) => {
    cdpCalls.push({ host, token })
    return { wsEndpoint: `wss://${host}/devtools/browser/x`, headers: trafficHeaders(token) }
  }
  return { api, log, sandboxes, cdpCalls, machines: new E2BMachines({ apiKey: 'k', api, resolveCdp }) }
}

test('the first use creates a private, auto-pausing sandbox; later uses reconnect to it', async () => {
  const f = fakeE2B()
  const a = await f.machines.ensure('u1', 'browser')
  const b = await f.machines.ensure('u1', 'browser')
  assert.equal(a.sandboxId, b.sandboxId)
  assert.deepEqual(f.log, ['create impulse-browser sbx1', 'connect sbx1'])
  const opts = f.sandboxes.get('sbx1')!.opts
  assert.deepEqual(opts.lifecycle, { onTimeout: 'pause', autoResume: true })
  assert.deepEqual(opts.network, { allowPublicTraffic: false, maskRequestHost: 'localhost:${PORT}' })
  assert.deepEqual(opts.metadata, { app: 'impulse', userId: 'u1', kind: 'browser' })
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
  assert.deepEqual(f.cdpCalls.map((c) => c.token), ['tok-1', 'tok-1'], 'the stored token is used when connect returns none')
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
  await f.machines.forkBrowsers('u1', 1)
})

test('user ids that could not be metadata are refused', async () => {
  const f = fakeE2B()
  await assert.rejects(f.machines.ensure('a b', 'browser'), /bad user id/)
  await assert.rejects(f.machines.ensure('', 'computer'), /bad user id/)
})

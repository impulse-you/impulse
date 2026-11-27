// Every way the code is started must load: the server, the worker on its own, and the scenario runner,
// which loads the worker first. A cycle between modules shows up only in one of these orders.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const load = (first: string, then: string) =>
  execFileSync(process.execPath, ['--input-type=module', '-e', `await import('./src/${first}'); await import('./src/${then}'); const { ticks } = await import('./src/ticks.ts'); console.log(ticks.map((t) => t.name).sort().join(','))`], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, IMPULSE_WORKER: '0', DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? 'postgres://localhost/none' },
    encoding: 'utf8',
  }).trim()

test('the modules load in either order, and the periodic jobs are registered once each', () => {
  const serverFirst = load('routes.ts', 'worker.ts')
  const workerFirst = load('worker.ts', 'routes.ts')
  assert.equal(serverFirst, workerFirst)
  const names = serverFirst.split(',')
  for (const job of ['habits', 'observations', 'waitlist']) assert.ok(names.includes(job), `${job} is registered`)
  assert.equal(new Set(names).size, names.length, 'no job is registered twice')
})

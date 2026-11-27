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

test('every package the server imports is installed in production, not only for development', async () => {
  // Production installs with --omit=dev: a server import of a development-only package passes every test here
  // and then fails to start once deployed.
  const { readdirSync, readFileSync } = await import('node:fs')
  const root = new URL('..', import.meta.url).pathname
  const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as { dependencies: Record<string, string> }
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : []))
  const missing = new Set<string>()
  for (const f of files(`${root}src`)) {
    // Import statements and dynamic imports only: a line of text that happens to say "from '…'" is not one.
    for (const m of readFileSync(f, 'utf8').matchAll(/^\s*(?:(?:import|export)\b[^'"\n]*?|\}\s*)\bfrom\s*['"]([^'".][^'"]*)['"]|^\s*import\s*['"]([^'".][^'"]*)['"]|\bimport\(\s*['"]([^'".][^'"]*)['"]\s*\)/gm)) {
      const spec = (m[1] ?? m[2] ?? m[3])!
      const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!
      if (!name.startsWith('node:') && !pkg.dependencies[name]) missing.add(`${name} (in ${f.slice(root.length)})`)
    }
  }
  assert.deepEqual([...missing], [])
})

// A promise that fails with nothing waiting on it must not end the process: Node exits on one by default, and
// with it go every page, webhook and call this copy was carrying. It is logged and the owner is told instead.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const run = (code: string) => {
  const env = { ...process.env }
  delete env.DATABASE_URL // the alert's own lookups fail here, and failing to alert must not matter either
  delete env.NODE_TEST_CONTEXT
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env, encoding: 'utf8', timeout: 20_000 })
}

test('an unhandled rejection is logged and alerted, and the process carries on', () => {
  const r = run(`
    const { guardProcess } = await import('./src/crash.ts')
    guardProcess()
    Promise.reject(new Error('the provider hung up'))
    await new Promise((r) => setTimeout(r, 300))
    console.log('still here')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /still here/)
  assert.match(r.stderr, /\[unhandled\].*the provider hung up/)
  assert.match(r.stderr, /\[alert\]/, 'the owner is told (here the alert itself fails, and says so)')
})

test('without the guard, the same rejection ends the process (what the guard is for)', () => {
  const r = run(`Promise.reject(new Error('the provider hung up')); await new Promise((r) => setTimeout(r, 300)); console.log('still here')`)
  assert.notEqual(r.status, 0)
  assert.doesNotMatch(r.stdout, /still here/)
})

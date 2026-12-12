// Every picture the Android app names must be in the repository. The app's icon, splash and Impulse's own picture
// are made by mobile/scripts/brand.sh, and the repository ignores pictures by default, so they were once left out:
// the app ran where it was built and would not bundle from a fresh checkout.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const mobile = join(root, 'mobile')

/** The files git keeps under mobile/, or nothing where this is not a checkout (an image built from the sources). */
function tracked(): Set<string> | undefined {
  try {
    return new Set(execFileSync('git', ['ls-files', 'mobile'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean))
  } catch {
    return undefined
  }
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const at = join(dir, name)
    return statSync(at).isDirectory() ? sources(at) : /\.tsx?$/.test(name) ? [at] : []
  })
}

test('every picture the app names in its settings and its screens is kept in the repository', () => {
  const kept = tracked()
  if (!kept) return
  const named = new Set<string>()
  // The app's settings: its icon, its splash, the notification's picture.
  for (const m of readFileSync(join(mobile, 'app.json'), 'utf8').matchAll(/"\.\/(assets\/[^"]+)"/g)) named.add(`mobile/${m[1]}`)
  // What a screen draws from a file.
  for (const file of sources(join(mobile, 'src'))) {
    for (const m of readFileSync(file, 'utf8').matchAll(/require\('([^']*assets\/[^']+)'\)/g)) named.add(resolve(dirname(file), m[1]!).slice(root.length + 1))
  }
  assert.ok(named.size >= 6, `the app names its pictures (${named.size} found)`)
  const missing = [...named].filter((f) => !kept.has(f)).sort()
  assert.deepEqual(missing, [], 'named by the app but not in the repository')
})

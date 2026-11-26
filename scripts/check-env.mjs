// Lists each key from .env.example as set, pending from you (REPLACE_ME in .env),
// or left for the build to fill in (empty).
// Prints names only, never values.
import { existsSync, readFileSync } from 'node:fs'

const parse = (file) =>
  existsSync(file)
    ? Object.fromEntries(
        readFileSync(file, 'utf8')
          .split('\n')
          .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/))
          .filter(Boolean)
          .map(([, k, v]) => [k, v.trim()]),
      )
    : {}

const example = readFileSync('.env.example', 'utf8').split('\n')
const env = parse('.env')
let section = ''
const counts = {}
for (const line of example) {
  const head = line.match(/^# --- (.+?) -+$/)
  if (head) {
    section = head[1]
    console.log(`\n${section}`)
    continue
  }
  const m = line.match(/^([A-Z0-9_]+)=/)
  if (!m) continue
  const value = env[m[1]] ?? process.env[m[1]]
  const state = value === 'REPLACE_ME' ? 'YOU    ' : value ? 'set    ' : 'build  '
  counts[state.trim()] = (counts[state.trim()] || 0) + 1
  console.log(`  ${state}  ${m[1]}`)
}
console.log(`\n${counts.set || 0} set, ${counts.YOU || 0} pending from you (REPLACE_ME), ${counts.build || 0} filled in by the build (empty)`)

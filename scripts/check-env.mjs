// Lists each key from .env.example as set or missing in .env (or the shell).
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
for (const line of example) {
  const head = line.match(/^# --- (.+?) -+$/)
  if (head) {
    section = head[1]
    console.log(`\n${section}`)
    continue
  }
  const m = line.match(/^([A-Z0-9_]+)=/)
  if (!m) continue
  const value = env[m[1]] || process.env[m[1]]
  const set = Boolean(value) && value !== 'REPLACE_ME'
  console.log(`  ${set ? 'set    ' : 'missing'}  ${m[1]}`)
}

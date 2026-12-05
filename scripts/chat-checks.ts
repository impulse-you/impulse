// Chat's habit checks and screenshots on iPhone (WebKit), Android (Chromium) and a computer (issue #242). Each
// check in scripts/chat-checks/ prints what it found; a line ending in "false", an error or a failed exit is a fault.
//
// Against a local preview seeded by scripts/chat-seed.ts (its two lines are the session and the group's id):
//
//   CHAT_SESSION=<token> CHAT_GROUP=<id> node scripts/chat-checks.ts [--shots] [--only <name>]
//
// CHAT_BASE (default http://localhost:3110) and CHAT_OUT (where screenshots go, default /tmp) can be set too.
// The browsers are Playwright's; in Docker: mcr.microsoft.com/playwright:v1.65.1-noble with the repo at /work.
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const shots = args.includes('--shots')
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined
if (!process.env.CHAT_SESSION) throw new Error('CHAT_SESSION is not set (scripts/chat-seed.ts prints it)')
const dir = new URL('./chat-checks/', import.meta.url).pathname
const all = readdirSync(dir).filter((f) => f.endsWith('.mjs')).filter((f) => (shots ? true : !f.startsWith('shots-'))).filter((f) => !only || f.includes(only)).sort()
const faults: string[] = []
for (const f of all) {
  console.log(`\n== ${f}`)
  const r = spawnSync(process.execPath, [dir + f, 'checks'], { encoding: 'utf8', env: process.env, timeout: 240_000 })
  const out = (r.stdout ?? '') + (r.stderr ?? '')
  const lines = out.split('\n').filter((l) => l.trim() && !/^\s+at /.test(l))
  console.log(lines.slice(0, 30).join('\n'))
  // A line ending in false is a fault, however many trues come before it ("…: true false").
  if (r.status !== 0 || lines.some((l) => /:\s*false\b|\| false\b|\sfalse\s*$|Error/.test(l))) faults.push(f)
}
console.log(faults.length ? `\n${faults.length} check(s) with a fault: ${faults.join(', ')}` : `\nAll ${all.length} checks passed.`)
process.exit(faults.length ? 1 : 0)

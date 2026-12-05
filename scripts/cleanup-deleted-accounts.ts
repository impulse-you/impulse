// One-off clean-up for accounts deleted before deletion erased everything (src/web/cleanup.ts). It prints what those
// accounts still hold, per table and per storage folder, and erases it only with --apply. Safe to run again.
// Usage: node --env-file=.env scripts/cleanup-deleted-accounts.ts [--apply]
import { cleanupDeleted, type LeftBehind } from '../src/web/cleanup.ts'
import { closeDb } from '../src/db/pool.ts'

const apply = process.argv.includes('--apply')

function show(title: string, l: LeftBehind) {
  console.log(`${title} (${l.accounts} deleted account${l.accounts === 1 ? '' : 's'})`)
  for (const [what, n] of Object.entries(l.rows)) console.log(`  rows   ${what.padEnd(32)} ${n}`)
  for (const [what, n] of Object.entries(l.files)) console.log(`  files  ${what.padEnd(32)} ${n}`)
  if (!Object.keys(l.rows).length && !Object.keys(l.files).length) console.log('  nothing')
}

try {
  const { found, left } = await cleanupDeleted(apply)
  show(apply ? 'Found and erased' : 'Would erase', found)
  if (left) show('Still there after erasing', left)
  else console.log('Dry run, nothing was changed. Run again with --apply to erase it.')
} finally {
  await closeDb()
}

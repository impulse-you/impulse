// Builds one person's data export through buildExport, as the export job does, and prints where it is stored, its
// size and its files. Sends nothing (the job tells the person; this does not). Rebuilding is safe: it rebuilds
// their newest export in place, or makes one when they have none, so running it twice leaves one export.
//
//   node --env-file-if-exists=.env scripts/export-person.ts <userId|phone>
//
// The export can then be downloaded from /settings/export for 7 days, after the code check.
import { closeDb, q } from '../src/db/pool.ts'
import { users } from '../src/db/repo.ts'
import { buildExport } from '../src/export/build.ts'
import { bytes } from '../src/export/md.ts'

const who = process.argv[2]
if (!who) throw new Error('usage: scripts/export-person.ts <userId|phone>')
try {
  const u = who.startsWith('+') ? await users.byPhone(who) : await users.byId(who)
  if (!u || u.status === 'deleted') throw new Error(`no such person: ${who}`)
  const [last] = await q<{ id: string }>(`SELECT id FROM exports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [u.id])
  const id = last?.id ?? (await q<{ id: string }>(`INSERT INTO exports (id, user_id) VALUES (gen_random_uuid()::text, $1) RETURNING id`, [u.id]))[0]!.id
  const started = Date.now()
  const b = await buildExport(u.id, id, new Date(), { beat: async () => void process.stdout.write('.') })
  console.log(`\nexport ${id} built in ${((Date.now() - started) / 1000).toFixed(1)} s`)
  console.log(`key   ${b.key}`)
  console.log(`size  ${bytes(b.size)} (${b.size} bytes)`)
  if (b.left || b.gone) console.log(`files left out for size ${b.left}, no longer kept ${b.gone}`)
  console.log(`files ${b.files.length}`)
  for (const f of b.files) console.log(`  ${f}`)
} finally {
  await closeDb()
}

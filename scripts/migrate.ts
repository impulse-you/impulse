// Applies the versioned migrations in drizzle/ (npm run db:migrate).
// With --baseline, records the first migration as already applied without
// running it: for a database created before the move from Prisma.
//
// IMPULSE_SKIP_MIGRATE=1 does nothing: for a preview that must not touch the live database's schema at all (one
// whose branch adds no migration, or one started only to look). Checked before anything is loaded or connected.
// A preview that does migrate may only add (db/migrations.ts NOT_ADDITIVE). docs/setup.md has the rules.
if (process.env.IMPULSE_SKIP_MIGRATE === '1') {
  console.log('migrations skipped: IMPULSE_SKIP_MIGRATE=1')
  process.exit(0)
}
const { readFileSync } = await import('node:fs')
const { createHash } = await import('node:crypto')
const { default: pg } = await import('pg')
const { closeDb, q } = await import('../src/db/pool.ts')
const { databaseUrls } = await import('../src/config.ts')
const { MIGRATE_LOCK } = await import('../src/db/locks.ts')
const { applyMigrations } = await import('../src/db/migrations.ts')

const folder = new URL('../drizzle', import.meta.url).pathname
if (process.argv.includes('--baseline')) {
  const journal = JSON.parse(readFileSync(`${folder}/meta/_journal.json`, 'utf8')) as { entries: Array<{ tag: string; when: number }> }
  const first = journal.entries[0]!
  const hash = createHash('sha256').update(readFileSync(`${folder}/${first.tag}.sql`, 'utf8')).digest('hex')
  await q(`CREATE SCHEMA IF NOT EXISTS drizzle`)
  await q(`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`)
  const done = await q(`SELECT 1 FROM drizzle.__drizzle_migrations WHERE hash = $1`, [hash])
  if (!done.length) await q(`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)`, [hash, first.when])
  console.log(`baseline ${first.tag} recorded`)
}
// Several copies of the app can start at the same moment (a deploy with more than one copy), and each runs
// this first. A lock lets one apply what is pending while the others wait and then find nothing to do.
// On a connection of its own, without the pool's limits: waiting for that lock, or building a large index, takes
// longer than an ordinary query may. Each migration's own lock waits are limited instead (db/migrations.ts). On the
// database's own address: the lock, and the settings, belong to the session, which a pooler would share.
const lock = new pg.Client({ connectionString: databaseUrls().direct, options: '-c timezone=UTC -c statement_timeout=0 -c lock_timeout=0' })
await lock.connect()
try {
  await lock.query('SELECT pg_advisory_lock($1)', [MIGRATE_LOCK])
  await applyMigrations(lock, folder)
} finally {
  await lock.query('SELECT pg_advisory_unlock($1)', [MIGRATE_LOCK]).catch(() => {})
  await lock.end()
}
console.log('migrations applied')
await closeDb()

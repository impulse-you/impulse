import './no-providers.ts' // never a real messaging provider, whatever the .env holds
process.env.IMPULSE_TYPING_DELAY ??= '0' // no typing pauses in tests
process.env.IMPULSE_DEBOUNCE_MS ??= '0' // no wait for more messages in tests
process.env.IMPULSE_GLANCE ??= '0' // no model call for the first-glance reaction in tests
process.env.IMPULSE_SPEND_CACHE_MS ??= '0' // tests write spend straight into the table and expect it seen; tests/spend-cache.test.ts covers the cache
process.env.IMPULSE_LEARN ??= '0' // no model call to learn from what the person wrote, unless a test turns it on
process.env.IMPULSE_RETENTION = '0' // the worker's loop runs in tests, and tests seed old rows on purpose; tests/retention.test.ts runs the pass itself
process.env.IMPULSE_SANDBOX_SWEEP = '0' // never in tests, whatever .env says: the worker's loop runs here and the key is real
// Import first in any test that touches Postgres: points the app at the test
// database (never the dev one) and gives a wipe helper.
const url = process.env.TEST_DATABASE_URL
export const hasDb = !!url && !url.includes('REPLACE_ME')
if (hasDb) process.env.DATABASE_URL = url
else delete process.env.DATABASE_URL

export async function wipe() {
  const { q } = await import('../../src/db/pool.ts')
  const rows = await q<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)
  await q(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} CASCADE`)
  ;(await import('../../src/agent/spent.ts')).forgetSpent() // what was kept of the spend table is gone with it
}

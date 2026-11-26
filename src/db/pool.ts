// One Postgres pool per process. Queries are plain SQL against the tables
// Prisma's migrations create (prisma/schema.prisma).
import pg from 'pg'
import { need } from '../config.ts'

let pool: pg.Pool | undefined

// Prisma's DateTime columns are `timestamp without time zone` holding UTC.
// Read them as UTC, write Dates as UTC, and run sessions in UTC so now()
// agrees; otherwise every time comparison is off by the machine's offset.
pg.types.setTypeParser(1114, (s: string) => new Date(s.replace(' ', 'T') + 'Z'))
pg.defaults.parseInputDatesAsUTC = true

export function db(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: need('DATABASE_URL'), max: 10, options: '-c timezone=UTC' })
  return pool
}

export async function q<T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db().query<T>(sql, params)
  return r.rows
}

export async function one<T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(sql, params))[0]
}

/** Runs `fn` in one transaction. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect()
  try {
    await c.query('BEGIN')
    const out = await fn(c)
    await c.query('COMMIT')
    return out
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    c.release()
  }
}

export async function closeDb() {
  await pool?.end()
  pool = undefined
}

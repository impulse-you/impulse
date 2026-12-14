// The tests' database: Node's own SQLite, in memory, behind the same Db interface the phone's SQLite has, so every
// query and migration the app runs is run here against a real SQLite engine.
import type { Db, Param } from '@/local/db/sql'

export function nodeDb(): Db {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (p: string) => { exec(s: string): void; prepare(s: string): { run(...p: Param[]): { changes: number | bigint }; all(...p: Param[]): unknown[]; get(...p: Param[]): unknown } } }
  const d = new DatabaseSync(':memory:')
  let depth = 0
  const self: Db = {
    run: async (sql, params = []) => ({ changes: Number(d.prepare(sql).run(...params).changes) }),
    all: async <T,>(sql: string, params: Param[] = []) => d.prepare(sql).all(...params) as T[],
    get: async <T,>(sql: string, params: Param[] = []) => (d.prepare(sql).get(...params) as T | undefined) ?? undefined,
    exec: async (sql) => d.exec(sql),
    async tx(fn) {
      // Nested calls join the open transaction, as one transaction at a time does on the phone.
      if (depth++) {
        try {
          return await fn()
        } finally {
          depth--
        }
      }
      d.exec('BEGIN')
      try {
        const out = await fn()
        d.exec('COMMIT')
        return out
      } catch (e) {
        d.exec('ROLLBACK')
        throw e
      } finally {
        depth--
      }
    },
  }
  return self
}

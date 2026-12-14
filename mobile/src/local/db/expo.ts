// The phone's SQLite (expo-sqlite) behind the Db interface. One file, opened once, in the app's own storage.
import * as SQLite from 'expo-sqlite'
import type { Db, Param } from './sql'

export const DB_NAME = 'impulse.db'

export async function openPhoneDb(): Promise<Db> {
  const d = await SQLite.openDatabaseAsync(DB_NAME)
  await d.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  // One transaction at a time: expo-sqlite's transactions share the connection, so a second one started while the
  // first is open would run inside it.
  let line: Promise<unknown> = Promise.resolve()
  const self: Db = {
    run: async (sql, params: Param[] = []) => ({ changes: (await d.runAsync(sql, params)).changes }),
    all: (sql, params: Param[] = []) => d.getAllAsync(sql, params),
    get: async (sql, params: Param[] = []) => (await d.getFirstAsync(sql, params)) ?? undefined,
    exec: (sql) => d.execAsync(sql),
    tx<T>(fn: () => Promise<T>): Promise<T> {
      const run = line.then(async () => {
        let out!: T
        await d.withTransactionAsync(async () => {
          out = await fn()
        })
        return out
      })
      line = run.catch(() => undefined)
      return run
    },
    close: () => d.closeAsync(),
  }
  return self
}

/**
 * Deletes the whole database file (Erase everything). The connection must be closed first, or the phone refuses. If
 * the file still cannot be deleted, every table in it is emptied, so nothing of the person's is left either way.
 */
export async function deletePhoneDb(): Promise<void> {
  try {
    await SQLite.deleteDatabaseAsync(DB_NAME)
  } catch {
    const d = await SQLite.openDatabaseAsync(DB_NAME)
    try {
      const tables = await d.getAllAsync<{ name: string }>("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
      for (const t of tables) await d.execAsync(`DROP TABLE IF EXISTS "${t.name.replace(/"/g, '""')}"`)
      await d.execAsync('PRAGMA user_version = 0; VACUUM;')
    } finally {
      await d.closeAsync()
    }
  }
}

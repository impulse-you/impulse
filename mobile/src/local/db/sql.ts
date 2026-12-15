// The database the on-device app keeps everything in, as a small interface: the phone's SQLite (expo.ts) in the app,
// Node's own SQLite in the tests, so every query runs against a real SQLite engine in both.
export type Param = string | number | null
export interface Db {
  run(sql: string, params?: Param[]): Promise<{ changes: number }>
  all<T>(sql: string, params?: Param[]): Promise<T[]>
  get<T>(sql: string, params?: Param[]): Promise<T | undefined>
  /** Runs statements that take no parameters (the migrations). */
  exec(sql: string): Promise<void>
  /** Runs `fn` as one transaction: all of it, or none if it throws. */
  tx<T>(fn: () => Promise<T>): Promise<T>
  /** Closes the connection, so the file can be deleted (Erase everything). */
  close?(): Promise<void>
}

let current: Db | undefined
/** Counts the databases opened: one replaced (Erase everything, a restore of the app) ends what the old one began. */
let generation = 0

/** The app's database, opened once (local/start.ts sets it). */
export function db(): Db {
  if (!current) throw new Error('The database is not open yet.')
  return current
}

export function setDb(d: Db | undefined) {
  current = d
  generation++
}

/**
 * Which database is open now. Work that runs a long time notes it when it starts and checks it before it writes,
 * so a task or an answer still going when everything is erased never writes into the fresh, empty one.
 */
export const dbGeneration = () => generation

/** The database if it is open, without opening it. */
export const openDb = () => current

/** A new id for a row made on this phone. */
export function newRowId(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } }
  if (g.crypto?.randomUUID) return g.crypto.randomUUID()
  const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`
}

/** Now, as the ISO text every row keeps its times in (sorts as it reads). */
export const nowIso = (clock: () => number = Date.now) => new Date(clock()).toISOString()

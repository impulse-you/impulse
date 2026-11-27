// The copies of the app that are running. Each one writes a line saying it is alive and how busy it is,
// every few seconds. Other copies read it to know who is there: to hand a task to the copy that holds a
// card's security code, and to decide how many copies are needed.
import { and, eq, gt, sql } from 'drizzle-orm'
import { orm } from './db/pool.ts'
import { replicas } from './db/schema.ts'
import { REPLICA } from './replica.ts'

/** A copy that has not written for this long is taken to be gone. */
export const ALIVE_MS = 45_000

export interface Load {
  running: number
  capacity: number
  calls: number
  draining: boolean
}

/** Writes this copy's line. */
export async function beat(load: Load, id = REPLICA): Promise<void> {
  await orm().insert(replicas).values({ id, ...load, heartbeatAt: sql`now()` }).onConflictDoUpdate({ target: replicas.id, set: { ...load, heartbeatAt: sql`now()` } })
}

/** The copies alive now. */
export async function alive(now = new Date()) {
  return orm().select().from(replicas).where(gt(replicas.heartbeatAt, new Date(now.getTime() - ALIVE_MS)))
}

/** Removes this copy's line when it leaves, and the lines of copies long gone. */
export async function leave(id = REPLICA): Promise<void> {
  await orm().delete(replicas).where(eq(replicas.id, id))
}
export async function sweepReplicas(now = new Date()): Promise<void> {
  await orm().delete(replicas).where(and(sql`${replicas.heartbeatAt} < ${new Date(now.getTime() - 10 * ALIVE_MS)}`))
}

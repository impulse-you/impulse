// Which job the code now running belongs to, so a send can check the job is still this worker's. A worker that
// stalls past the heartbeat (a long pause, a blocked loop) loses its job to another worker, which runs it again.
// When the first one wakes, what it was about to send has been sent already by the second: each send asks first.
// Imports nothing, so the delivery path can load it without the database layer.
import { AsyncLocalStorage } from 'node:async_hooks'

/** The job this code runs for was taken over by another worker: whatever it was doing stops here. */
export class JobLost extends Error {
  constructor(id: string) {
    super(`job ${id} was taken over by another worker; this one stops`)
  }
}

interface Holding {
  id: string
  /** Asks the database whether this claim still holds the job. */
  still: () => Promise<boolean>
  lost: boolean
  /** This claim ended the job itself (done, put back, failed): what it sends after that, it sends as its holder. */
  ended: boolean
}

const store = new AsyncLocalStorage<Holding>()

/** Runs `f` as the holder of a job; everything it starts, awaited or not, carries the job with it. */
export function holding<T>(id: string, still: () => Promise<boolean>, f: () => Promise<T>): Promise<T> {
  return store.run({ id, still, lost: false, ended: false }, f)
}

/** Marks the job as lost (its heartbeat found another holder), so the next send stops without asking. */
export function lostJob() {
  const h = store.getStore()
  if (h) h.lost = true
}

/** Notes that this claim has ended its job: a closing word it sends next (the line saying a reply failed) goes. */
export function endedJob() {
  const h = store.getStore()
  if (h) h.ended = true
}

/** Throws JobLost when the code running is a job's and that job is no longer held by it. Outside a job, nothing. */
export async function stillHeld(): Promise<void> {
  const h = store.getStore()
  if (!h || h.ended) return
  if (h.lost || !(await h.still())) {
    h.lost = true
    throw new JobLost(h.id)
  }
}

/** The id of the job the code now running belongs to, if any: kept with what it sends, so a retry finds its own sends. */
export function heldJob(): string | undefined {
  return store.getStore()?.id
}

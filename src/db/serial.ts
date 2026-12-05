// A pg.Client runs one query at a time. Sent a second while the first runs, it queues it itself, with a deprecation
// warning, and pg 9 will refuse it. The connections the app keeps for itself (the passes' locks, the leader's lock,
// the listening one) can be asked by several callers in the same moment, so each sends its queries through one of these.

/** Runs the calls given to it one after another, in the order they came, whether the one before failed or not. */
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(f: () => Promise<T>): Promise<T> => {
    const next = last.then(f, f)
    last = next.catch(() => {})
    return next
  }
}

// Periodic work, registered by the modules that own it and run by the worker loop.
// This module imports nothing on purpose: modules register here while they load, and some of them are
// loaded by the worker itself, so the list must exist before any of them runs.
export const ticks: Array<{ name: string; everyMs: number; last: number; run: () => Promise<unknown> }> = []

/** Runs `run` about every `everyMs` milliseconds while the worker is up. */
export function onTick(name: string, everyMs: number, run: () => Promise<unknown>) {
  ticks.push({ name, everyMs, last: 0, run })
}

/**
 * Work every copy does for itself, not only the leading one: checks of what this copy alone has counted in memory
 * (metrics.ts). Run from the worker loop's turn; never two of one at once, and a failure is logged, never thrown.
 */
export const copyTicks: Array<{ name: string; everyMs: number; last: number; running: boolean; run: () => Promise<unknown> }> = []

/** Runs `run` on every copy about every `everyMs` milliseconds, the first time `everyMs` after this copy starts. */
export function onCopyTick(name: string, everyMs: number, run: () => Promise<unknown>) {
  copyTicks.push({ name, everyMs, last: Date.now(), running: false, run })
}

/** Starts each copy tick whose time has come, in the background. Returns the names started. */
export function runCopyTicks(now = Date.now()): string[] {
  const started: string[] = []
  for (const t of copyTicks) {
    if (t.running || now - t.last < t.everyMs) continue
    t.last = now
    t.running = true
    started.push(t.name)
    void t.run().catch((e) => console.error(`[${t.name}]`, String(e).slice(0, 200))).finally(() => (t.running = false))
  }
  return started
}

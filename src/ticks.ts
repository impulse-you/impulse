// Periodic work, registered by the modules that own it and run by the worker loop.
// This module imports nothing on purpose: modules register here while they load, and some of them are
// loaded by the worker itself, so the list must exist before any of them runs.
export const ticks: Array<{ name: string; everyMs: number; last: number; run: () => Promise<unknown> }> = []

/** Runs `run` about every `everyMs` milliseconds while the worker is up. */
export function onTick(name: string, everyMs: number, run: () => Promise<unknown>) {
  ticks.push({ name, everyMs, last: 0, run })
}

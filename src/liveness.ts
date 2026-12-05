// Whether this copy's background work is still moving, for /health. A copy whose work loop is stuck (a call that
// never returns) or that leads while its passes have stopped looked well to the host: /health only asked the
// database for "SELECT 1", so nothing restarted it and nothing said so. Kept in memory, since it is about this
// process only. Imports nothing but the passes' own record, so the server can read it without starting a worker.
import { passEnded } from './passes.ts'

/** How long the loop or a frequent pass may go quiet before this copy is reported unwell. */
export const QUIET_MS = 2 * 60_000

const state = {
  /** When the work loop last finished a turn; undefined while no loop runs here (IMPULSE_WORKER=0). */
  loopAt: undefined as number | undefined,
  draining: false,
  /** Since when this copy has led, and the passes it runs with how often each runs. */
  leadingSince: undefined as number | undefined,
  passes: new Map<string, number>(),
}

/** The work loop finished a turn. */
export function loopTurned(now = Date.now()) {
  state.loopAt = now
}

/** The loop is stopping (a deploy, a scale-down): it is meant to go quiet now. */
export function loopStopping() {
  state.draining = true
}

/** Whether this copy leads, and the passes it runs (asked each turn of the loop, see worker.ts runDue). */
export function leads(yes: boolean, passes: Array<{ name: string; everyMs: number }>, now = Date.now()) {
  if (!yes) {
    state.leadingSince = undefined
    return
  }
  state.leadingSince ??= now
  for (const p of passes) state.passes.set(p.name, p.everyMs)
}

/**
 * Why this copy is unwell, or undefined when it is not: its loop has not turned for QUIET_MS, or it leads and a
 * pass that runs at least once a minute has not ended for QUIET_MS past its interval. Slower passes are covered by
 * their deadline instead (passes.ts). A copy that has just started, or just taken the lead, is given that long.
 */
export function unwell(now = Date.now()): string | undefined {
  if (state.loopAt === undefined || state.draining) return undefined
  if (now - state.loopAt > QUIET_MS) return `the work loop has not turned for ${Math.round((now - state.loopAt) / 1000)} s`
  if (state.leadingSince === undefined) return undefined
  for (const [name, everyMs] of state.passes) {
    if (everyMs > 60_000) continue
    const last = Math.max(passEnded.get(name) ?? 0, state.leadingSince)
    if (now - last > QUIET_MS + everyMs) return `the ${name} pass has not ended for ${Math.round((now - last) / 1000)} s`
  }
  return undefined
}

/** Forgets everything (tests). */
export function resetLiveness() {
  state.loopAt = undefined
  state.draining = false
  state.leadingSince = undefined
  state.passes.clear()
}

// How many copies of the app should be running, decided from how much work there is, and asked of the host.
//
// One copy runs when there is little to do, so nothing is paid for that is not needed. When work piles up
// beyond what the running copies can take, more are asked for at once. When it has been quiet for a while,
// one is given back, then another, never below the minimum.
//
// What the host does with a change, measured on Railway (2026-11-28): the number of copies is the
// `numReplicas` of the service's region in `multiRegionConfig`; changing it starts a fresh set of that many
// copies from the same image (no rebuild, about forty seconds) and then stops the old set. So a change
// replaces every copy, the one deciding included. That is why:
//   - the state lives in the database (`scaling`), not in a copy's memory;
//   - changes are kept few: up in one jump to what is needed, down one step at a time after a long quiet;
//   - a copy being replaced finishes its work and hands tasks over (see server.ts and agent/task.ts).
//
// It runs on the leading copy only (leader.ts) and is off unless IMPULSE_AUTOSCALE=1.
import { eq } from 'drizzle-orm'
import { orm } from './db/pool.ts'
import { scaling } from './db/schema.ts'
import { jobs } from './db/repo.ts'
import { alive } from './replicas.ts'

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export const scalingOn = () => process.env.IMPULSE_AUTOSCALE === '1'

/** The knobs, each an environment variable. */
export const knobs = () => ({
  /** Never fewer copies than this, never more than that. The maximum is the cost ceiling. */
  min: Math.max(1, Math.floor(num('IMPULSE_SCALE_MIN', 1))),
  max: Math.floor(num('IMPULSE_SCALE_MAX', 5)),
  /** More copies are asked for when work in hand and waiting would fill the workers beyond this share. */
  upAt: num('IMPULSE_SCALE_UP_AT', 0.75),
  /** A copy is given back only when the work would fill the remaining workers to no more than this share. */
  downAt: num('IMPULSE_SCALE_DOWN_AT', 0.4),
  /** ...and has done so for this long without a break. */
  quietMs: num('IMPULSE_SCALE_QUIET_MINUTES', 10) * 60_000,
  /** Work that has waited this long means there are too few copies, whatever the arithmetic says. */
  waitMs: num('IMPULSE_SCALE_WAIT_SECONDS', 20) * 1000,
  /** After a change, nothing is changed again for this long: the new copies need time to start and take work. */
  settleMs: num('IMPULSE_SCALE_SETTLE_SECONDS', 180) * 1000,
})

/** What the autoscaler sees. */
export interface Sight {
  /** Copies alive and taking work, and how many jobs each can run at once. */
  copies: number
  perCopy: number
  /** Jobs running now, and jobs a free worker could take now. */
  running: number
  waiting: number
  /** How long the oldest waiting job has waited. */
  oldestMs: number
}

export interface State {
  target: number
  changedAt: Date
  lowSince: Date | null
}

export interface Decision {
  target: number
  lowSince: Date | null
  /** Set when the number of copies should change now. */
  reason?: string
}

/**
 * The decision, with nothing else in it: given what is seen and what was last asked for, what to ask for now.
 * Up at once, to what the work needs. Down one step, after the quiet has lasted. Nothing while the last
 * change is still settling.
 */
export function decide(sight: Sight, state: State, now: Date, k = knobs()): Decision {
  const clamp = (n: number) => Math.min(k.max, Math.max(k.min, n))
  const target = clamp(state.target)
  const stay = (lowSince: Date | null): Decision => ({ target, lowSince })
  if (target !== state.target) return { target, lowSince: null, reason: `the limits are ${k.min} to ${k.max} copies` }
  if (now.getTime() - state.changedAt.getTime() < k.settleMs) return stay(state.lowSince)
  const perCopy = Math.max(1, sight.perCopy)
  const work = sight.running + sight.waiting
  // Up: the copies that are there cannot take the work at a comfortable load, or work has waited too long.
  let needed = clamp(Math.ceil(work / (perCopy * k.upAt)))
  if (sight.waiting > 0 && sight.oldestMs > k.waitMs) needed = clamp(Math.max(needed, target + 1))
  if (needed > target) {
    const why = sight.waiting > 0 && sight.oldestMs > k.waitMs ? `${sight.waiting} job(s) waiting, the oldest for ${Math.round(sight.oldestMs / 1000)} s` : `${work} job(s) for ${target * perCopy} workers`
    return { target: needed, lowSince: null, reason: `more work than the copies can take: ${why}` }
  }
  // Down: one fewer copy would still be lightly loaded, nothing is waiting, and it has been so for a while.
  const quiet = target > k.min && sight.waiting === 0 && work <= (target - 1) * perCopy * k.downAt
  if (!quiet) return stay(null)
  const since = state.lowSince ?? now
  if (now.getTime() - since.getTime() < k.quietMs) return stay(since)
  return { target: target - 1, lowSince: null, reason: `quiet for ${Math.round(k.quietMs / 60_000)} minutes: ${work} job(s) for ${target * perCopy} workers` }
}

// ---- The host -----------------------------------------------------------------

/** Asks the host for a number of copies. Railway in production; tests stand in for it. */
export type Host = (copies: number) => Promise<void>

/** Railway's Public API, with a project token (IMPULSE_RAILWAY_TOKEN). The ids are ones Railway gives every copy. */
export const railway: Host = async (copies) => {
  const token = process.env.IMPULSE_RAILWAY_TOKEN
  const serviceId = process.env.RAILWAY_SERVICE_ID
  const environmentId = process.env.RAILWAY_ENVIRONMENT_ID
  const region = process.env.IMPULSE_SCALE_REGION ?? process.env.RAILWAY_REPLICA_REGION
  if (!token || !serviceId || !environmentId || !region) throw new Error('scaling is not set up: it needs IMPULSE_RAILWAY_TOKEN and the host\'s service, environment and region')
  const r = await fetch('https://backboard.railway.com/graphql/v2', {
    method: 'POST',
    headers: { 'project-access-token': token, 'content-type': 'application/json' },
    body: JSON.stringify({
      query: 'mutation ($s: String!, $e: String!, $i: ServiceInstanceUpdateInput!) { serviceInstanceUpdate(serviceId: $s, environmentId: $e, input: $i) }',
      variables: { s: serviceId, e: environmentId, i: { multiRegionConfig: { [region]: { numReplicas: copies } } } },
    }),
    signal: AbortSignal.timeout(20_000),
  })
  const d = (await r.json().catch(() => ({}))) as { data?: { serviceInstanceUpdate?: boolean }; errors?: Array<{ message: string }> }
  if (!r.ok || d.errors?.length || d.data?.serviceInstanceUpdate !== true) throw new Error(`the host refused the change (${r.status}): ${d.errors?.map((e) => e.message).join('; ') ?? 'no reason given'}`)
}

// ---- One look ------------------------------------------------------------------

const ROW = 'app'

async function alert(key: string, text: string) {
  const { alertOwner } = await import('./safety/alerts.ts')
  await alertOwner(key, text)
}

/** What is seen now: the copies that are alive and not on their way out, and the work. */
export async function look(now = new Date()): Promise<Sight> {
  const here = (await alive(now)).filter((r) => !r.draining)
  const w = await jobs.waiting()
  return {
    copies: here.length,
    perCopy: Math.max(1, ...here.map((r) => r.capacity)),
    running: here.reduce((a, r) => a + r.running, 0),
    waiting: w.count,
    oldestMs: w.oldestMs,
  }
}

/**
 * One look, and a change if one is due. Returns what was done, for the log. It fails safe: if the work cannot
 * be read or the host refuses, nothing changes, and the people who run Impulse are told once a day.
 */
export async function scaleOnce(host: Host = railway, now = new Date(), k = knobs()): Promise<string> {
  const sight = await look(now)
  let [state] = await orm().select().from(scaling).where(eq(scaling.id, ROW))
  if (!state) {
    // First run: what is running now is what was asked for.
    const target = Math.min(k.max, Math.max(k.min, sight.copies || k.min))
    ;[state] = await orm().insert(scaling).values({ id: ROW, target, reason: 'started' }).onConflictDoNothing().returning()
    if (!state) [state] = await orm().select().from(scaling).where(eq(scaling.id, ROW))
  }
  const settled = now.getTime() - state!.changedAt.getTime() >= k.settleMs
  // What was asked for has not come about, well after it should have: say so, and do not pile changes on top.
  if (settled && sight.copies !== state!.target) {
    void alert('scale:mismatch', `${state!.target} copies of the app were asked for, and ${sight.copies} are running, ${Math.round((now.getTime() - state!.changedAt.getTime()) / 60_000)} minutes after the change. Check the host.`)
    if (sight.copies === 0) return `no copy is reporting; nothing changed`
  }
  const d = decide(sight, state!, now, k)
  if (!d.reason) {
    if ((d.lowSince?.getTime() ?? 0) !== (state!.lowSince?.getTime() ?? 0)) await orm().update(scaling).set({ lowSince: d.lowSince }).where(eq(scaling.id, ROW))
    if (d.target >= k.max && sight.waiting > 0 && sight.oldestMs > k.waitMs && settled) {
      void alert('scale:max', `the app is at its maximum of ${k.max} copies and work is still waiting (${sight.waiting} job(s), the oldest for ${Math.round(sight.oldestMs / 1000)} s). Raise IMPULSE_SCALE_MAX or IMPULSE_WORKERS if this is real demand.`)
    }
    return `${state!.target} copies; ${sight.running} running, ${sight.waiting} waiting; no change`
  }
  try {
    await host(d.target)
  } catch (err) {
    void alert('scale:failed', `the number of copies could not be changed from ${state!.target} to ${d.target}: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`)
    return `wanted ${d.target} copies (${d.reason}); the host refused: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`
  }
  await orm().update(scaling).set({ target: d.target, changedAt: now, reason: d.reason, lowSince: null }).where(eq(scaling.id, ROW))
  return `${state!.target} -> ${d.target} copies: ${d.reason}`
}

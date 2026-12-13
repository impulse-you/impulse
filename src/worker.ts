// The background process: runs jobs (agent wakes, tasks), fires schedules,
// sends the waiting-on-you nudge, reports interrupted tasks, and runs the
// initiative loop that lets the agent start conversations on its own.
import { onTick, runCopyTicks, ticks } from './ticks.ts'
import { claimSeconds, jobSeconds, timed } from './metrics.ts'
import { mayRaise, prefsOf, type Kind } from './agent/pace.ts'
import { REPLICA, leaving } from './replica.ts'
import { peopleNudge } from './people/nudge.ts'
import { leading, stopLeading } from './leader.ts'
import { BULK, events, eveningUsers, jobs, loops, memory, messages, queueEvening, queueQuiet, quietUsers, schedules, tasks, TRIES, users, type Job } from './db/repo.ts'
import { agentTurn, gaveUp } from './agent/turn.ts'
import { bankCodeLate, reportOrphan, runTask } from './agent/task.ts'
import { changed } from './db/changes.ts'
import { nextRun } from './schedule/cron.ts'
import { decide, SpendCapReached } from './agent/claude.ts'
import { localHour, MAIL_WORTH_RAISING } from './agent/policy.ts'
import { config } from './config.ts'
import { endedJob, holding, JobLost, lostJob } from './held.ts'
import { closePassLocks, deadlineFor, drain, inParallel, runPass } from './passes.ts'
import * as liveness from './liveness.ts'
import { tx } from './db/pool.ts'
import { handlerOf } from './runnow.ts'
import { slowDown } from './connect/quota.ts'

const WORKER = REPLICA
export const NUDGE_AFTER_MS = 30 * 60_000
/** How long Impulse waits on a person before letting something go. */
export const LET_GO_AFTER_MS = 48 * 3600_000
const INITIATIVE_QUIET_MS = 4 * 3600_000

// Job kinds other modules handle are registered in runnow.ts, so that a job can also be run in place there
// (queueOrRun) by modules this one imports, such as agent/claude.ts.
export { onJob } from './runnow.ts'

/**
 * How long to wait before trying again, when an error means a provider asked us to slow down (a rate limit, an
 * overloaded model, too many sandboxes at once); undefined for any other error. Honours the provider's own
 * "retry after" when it gives one, and spreads the retries so they do not all come back at the same moment.
 */
export function busyFor(err: unknown): number | undefined {
  const e = err as { status?: number; headers?: { get?: (k: string) => string | null } | Record<string, string>; message?: string }
  const text = String(e?.message ?? err)
  const status = typeof e?.status === 'number' ? e.status : undefined
  // Only real signals: an HTTP status of 429 or 529 (on the error, or as our adapters write it, "<api> 429:"),
  // the Claude API's error types, WhatsApp's rate-limit codes, Telegram's flood reply. Not any "429" in a
  // message (a total of ₹429 is not a rate limit) and not a database's "concurrent update".
  // Bulk Google work told to wait its turn (connect/quota.ts) says for how long.
  if (typeof (err as { waitMs?: unknown })?.waitMs === 'number') return (err as { waitMs: number }).waitMs
  // Google's 403 that means a quota was used up (not one that refuses for good, such as a missing permission).
  const googleQuota = /^Google 403:/.test(text) && slowDown(403, text)
  const busy = status === 429 || status === 529 || googleQuota || /\s(429|529):|rate_limit_error|overloaded_error|\(#130429\)|\(#131056\)|too many requests/i.test(text)
  if (!busy) return undefined
  const h = e?.headers
  const header = h && typeof (h as { get?: unknown }).get === 'function' ? (h as { get: (k: string) => string | null }).get('retry-after') : (h as Record<string, string> | undefined)?.['retry-after']
  const said = Number(header ?? text.match(/retry after (\d+)/i)?.[1])
  const base = Number.isFinite(said) && said > 0 ? said * 1000 : 30_000
  return Math.min(10 * 60_000, base) * (1 + Math.random() * 0.5)
}

/** How long to put a job back for after `err`, or undefined to treat it as a failure. Never for a task: a task
 * gets one try, because it may have paid before it stopped (task.ts reports what happened instead). */
export const pauseFor = (job: Pick<Job, 'kind'>, err: unknown) => (job.kind === 'task_run' ? undefined : busyFor(err))

export async function runJob(job: Job): Promise<void> {
  const started = new Date()
  // A wake on its last try that fails leaves the person who wrote with nothing: they are told (see gaveUp).
  const last = async (tries: number, err: unknown) => {
    if (job.kind === 'agent_turn' && job.userId && tries >= TRIES) await gaveUp(job.userId, started, { again: !!(job.payload as { again?: boolean } | null)?.again, error: err })
    // A message that came in and could not be handled in five tries never reaches the person's Impulse.
    if (job.kind === 'inbound' && tries >= TRIES) await deadInbound(job)
    // Any other job that has used its tries is work that will not happen: the owner hears, once an hour. A reply
    // given up on is said by gaveUp, a task by the person's own news of it.
    else if (job.kind !== 'agent_turn' && job.kind !== 'task_run' && tries >= TRIES) await deadJobs(1, job.kind, String(job.id))
  }
  // Every send made for this job first checks the job is still this claim's (held.ts): one that stalled and lost
  // it to another worker must not send again what that worker sends.
  return timed(jobSeconds, { kind: job.kind }, holding(job.id, async () => !job.holder || (await jobs.holds(job.id, job.holder)), () => runHeld(job, started, last)))
}

async function runHeld(job: Job, started: Date, last: (tries: number, err: unknown) => Promise<void>): Promise<void> {
  const beat = async () => {
    if (!(await jobs.heartbeat(job.id, job.holder))) lostJob()
  }
  const timer = setInterval(() => void beat().catch((e) => console.warn('[worker] heartbeat', String(e).slice(0, 160))), 30_000)
  // While a reply is being worked on, the chat shows Impulse typing: its screens hear when that starts and stops.
  const typing = () => (job.kind === 'agent_turn' ? changed.typing({ userId: job.userId }) : job.kind === 'group_turn' ? changed.typing({ groupId: String((job.payload as { groupId?: unknown } | null)?.groupId ?? '') }) : undefined)
  typing()
  try {
    if (job.kind === 'agent_turn' && job.userId) await agentTurn(job.userId, new Date(), undefined, job.attempts, { waited: !!(job.payload as { slow?: boolean } | null)?.slow, reset: !!(job.payload as { reset?: boolean } | null)?.reset })
    else if (job.kind === 'task_run') await runTask(job, beat)
    else if (job.kind === 'bank_code_late') await bankCodeLate(job)
    else if (job.kind === 'schedules') await fireDue((job.payload as { ids?: string[] }).ids ?? [])
    else if (job.kind === 'initiative') await personJob(job, (zone, now) => { const h = localHour(now, zone); return h >= 9 && h <= 20 }, (id, now) => considerInitiative(id, now))
    else if (job.kind === 'evening') await personJob(job, (zone, now) => localHour(now, zone) === 20, async (id, now) => considerEvening((await users.byId(id))!, now))
    else {
      const h = handlerOf(job.kind)
      if (!h) throw new Error(`no handler for job ${job.kind}`)
      await h(job, beat)
    }
    if (!(await jobs.done(job.id, job.holder))) console.warn(`[worker] ${job.kind} ${job.id} finished after another worker took it over; its finish is not counted`)
  } catch (err) {
    // Another worker holds the job now: it decides how the job ends, not this one.
    if (err instanceof JobLost) return void console.warn(`[worker] ${job.kind} ${job.id}: ${err.message}`)
    const pause = pauseFor(job, err)
    if (pause !== undefined) {
      // Not a failure: a provider asked us to slow down. Back in the queue, the try not counted.
      console.warn(`[worker] ${job.kind} ${job.id} put back for ${Math.round(pause / 1000)} s: ${String(err instanceof Error ? err.message : err).slice(0, 140)}`)
      const tries = await jobs.later(job.id, String(err), pause, job.holder)
      if (tries === undefined) return
      endedJob()
      await last(tries, err)
      return
    }
    console.error(`[worker] ${job.kind} ${job.id} failed:`, err)
    const capped = err instanceof SpendCapReached
    if (!(await jobs.failed(job.id, String(err), capped ? 3600_000 : 30_000 * 2 ** job.attempts, job.holder))) return
    endedJob()
    // Not silence: one plain line a day, sent without a model, so they know it is us and not them.
    if (capped && job.userId && (job.kind === 'agent_turn' || job.kind === 'task_run')) await busyNotice(job.userId)
    await last(job.attempts, err)
  } finally {
    clearInterval(timer)
    typing()
  }
}

/**
 * The schedules pass, sized for the morning peak. At a million people, an 08:00 brief that many of them keep
 * in one time zone means about 300 schedules a second to fire (a million briefs spread over the hour it takes
 * them to be set across a zone, or 50,000 due in the same minute in one city).
 *
 * - The leader takes 2,500 at a time, in one statement that marks them and queues a job for each 50, and keeps
 *   taking until a batch comes back short or 10 s pass. A pass starts every 5 s.
 * - Measured on one laptop with a 10-connection pool (tests/passes.test.ts): 10,000 due in one minute were
 *   claimed and queued in about 0.25 s and all fired in about 3 s, so about 3,000 a second from one copy.
 *   That is ten times the peak, and more copies add workers.
 * - Firing makes no model call: a job's 50 are moved on, given their events and woken in three statements.
 *   The agent turns they wake are the ordinary reply work, which the autoscaler sizes.
 */
export const SCHEDULES_EVERY_MS = 5_000
export const SCHEDULES_BATCH = 2_500
export const SCHEDULES_PER_JOB = 50

/** Queues jobs that fire what is due. Returns how many schedules it took. */
export async function queueSchedules(now = new Date(), batch = SCHEDULES_BATCH) {
  return (await drain('schedules', (limit) => schedules.claimDue(now, limit, SCHEDULES_PER_JOB), batch)).taken
}

/**
 * Fires these schedules if they are still due: a timer event on the owner's agent, or a turn in the group whose
 * set time it is. Each one only by the caller that moves it on, so a job run twice, or a schedule queued twice,
 * fires once.
 */
export async function fireDue(ids: string[], now = new Date()) {
  const due = (await schedules.dueOf(ids, now)).filter((s) => s.nextRunAt)
  // All of them moved on in one statement, their events written in one and their agents woken in one: at the
  // morning peak a write each would be several hundred commits a second for a single job's worth.
  // Moved on and told in one transaction: a job that dies between the two leaves neither, and its retry fires
  // them, where otherwise the schedule would have moved on with nobody told.
  const fired = await tx(async (c) => {
    const mine = await schedules.claimMany(due.map((s) => ({ id: s.id, wasDueAt: s.nextRunAt!, next: s.cron ? nextRun(s.cron, s.timeZone, now) : undefined })), c)
    const fired = due.filter((s) => mine.has(s.id))
    await events.addMany(fired.filter((s) => s.kind !== 'group').map((s) => ({
      userId: s.userId,
      kind: 'timer',
      // When it was due, so a timer fired late is not presented as on time (schedule/late.ts).
      // `planned`: Impulse set it itself (one keyed to a booking or a habit), so what it says is its own words.
      payload: { scheduleId: s.id, kind: s.kind, title: s.title, instructions: (s.payload as { instructions?: string } | null)?.instructions, dueAt: s.nextRunAt!.toISOString(), ...((s.payload as { key?: string } | null)?.key ? { planned: true } : {}) },
    })), c)
    // A group's set time belongs to the group: it comes as a turn in that chat, not as a word to the member it is
    // kept under. Queued in the same transaction, so a firing whose turn could not be queued is not moved on.
    const { groupDue } = await import('./groups/groups.ts')
    for (const s of fired.filter((s) => s.kind === 'group')) await groupDue(s, c)
    return fired
  })
  return fired.length
}

/**
 * Fires due schedules here and now, a batch at a time, instead of queueing jobs: for scripts and tests. The app
 * runs queueSchedules, and the jobs it queues run fireDue on every copy.
 */
export async function fireSchedules(now = new Date(), batch = SCHEDULES_BATCH) {
  return (await drain('schedules', async (limit) => {
    const r = await schedules.claimDue(now, limit)
    await fireDue(r.ids, now)
    return r
  }, batch)).taken
}

/** One reminder ~30 minutes after a task started waiting on the person, never more (R9.10). */
/**
 * One reminder, half an hour after the person goes quiet, for each thing Impulse is still waiting on them for.
 * As Instinct does: it asked for an address at 10:40, the person went on asking about cards, UPI and wallets
 * until 11:02, and at 11:32 came "Whenever you're ready, send me the delivery address and how you want to
 * pay". So the half hour runs from their last message, and writing about other things does not cancel it.
 */
export async function sendNudges(now = new Date()) {
  // Notes beside a waiting task are that task's wait: closed, so the person hears once.
  await loops.closeBesideTasks(now)
  let reminded = 0
  // A batch each pass, of people who have been quiet for the half hour (checked in the query).
  for (const t of await tasks.needingNudge(NUDGE_AFTER_MS, now)) {
    // Marked first, and only by one caller: the reminder is sent once however many copies are looking.
    if (!(await tasks.claimNudge(t.id))) continue
    await events.add(t.userId, 'nudge', { taskId: t.id, title: t.title, waitingFor: t.waitingFor, replyTo: t.startedBy })
    reminded++
  }
  // The same for something asked in chat, outside any task (an address before an order can start).
  for (const l of await loops.needingNudge(NUDGE_AFTER_MS, now)) {
    if (!(await loops.claimNudge(l.id, now))) continue
    await events.add(l.userId, 'nudge', { loopId: l.id, about: l.about, need: l.need, replyTo: l.replyTo })
    reminded++
  }
  return reminded
}


/**
 * Two days with no answer on something Impulse was waiting for: it lets it go, with one short note saying how
 * to pick it back up, in the person's daytime. They may have written about other things meanwhile (in the chat
 * this copies, they asked about the weather and a wallet and never came back to the order). An assistant
 * that neither chases for ever nor silently forgets.
 */
export async function letGo(now = new Date()) {
  await loops.closeBesideTasks(now)
  let n = 0
  // A batch each pass, of people for whom it is daytime (checked in the query).
  for (const l of await loops.stale(LET_GO_AFTER_MS, now)) {
    if (!(await loops.claimLetGo(l.id, now))) continue
    await events.add(l.userId, 'let_go', { about: l.about, need: l.need, replyTo: l.replyTo })
    n++
  }
  for (const t of await tasks.waitingSince(LET_GO_AFTER_MS, now)) {
    // Whether or not they have written about other things since: what matters is that this has had no answer
    // for two days (an answer resumes the task, which takes it out of waiting).
    if (!(await tasks.claimLetGo(t.id))) continue
    await events.add(t.userId, 'let_go', { taskId: t.id, about: t.title, need: t.waitingFor ?? 'an answer', replyTo: t.startedBy })
    n++
  }
  return n
}

/**
 * Says so, once a day, if anyone's time zone is one the database does not know. Their daytime would be judged
 * by UTC without a word (as it was for everyone in India): messages meant for the day going out at night.
 */
export async function reportUnknownZones() {
  const { unknownZones } = await import('./db/repo.ts')
  const odd = await unknownZones()
  if (!odd.length) return 0
  const zones = [...new Set(odd.map((u) => u.timeZone))].slice(0, 8).join(', ')
  console.error(`[zones] ${odd.length} active people have a time zone the database does not know: ${zones}`)
  const { alertOwner } = await import('./safety/alerts.ts')
  await alertOwner('unknown-zones', `${odd.length} active ${odd.length === 1 ? 'person has' : 'people have'} a time zone the database does not know (${zones}). Their daytime is being judged by UTC. Add the name to src/zones.ts.`)
  return odd.length
}

/** Tells the owner, once an hour, that an incoming message was given up on: it is in the jobs table (kind inbound). */
async function deadInbound(job: Job) {
  console.error(`[intake] inbound job ${job.id} gave up after ${TRIES} tries`)
  const { alertOwner } = await import('./safety/alerts.ts')
  await alertOwner('inbound-dead', `an incoming message could not be handled in ${TRIES} tries and was given up on (job ${job.id}). Its error is on the job row.`, 3600_000)
}

/** Tells the owner, once an hour, that jobs were closed with their work undone. */
async function deadJobs(n: number, kind: string, detail: string) {
  console.error(`[worker] ${n} ${kind} job(s) closed undone: ${detail}`)
  const { alertOwner } = await import('./safety/alerts.ts')
  await alertOwner('jobs-dead', `${n === 1 ? 'A job' : `${n} jobs`} (${kind}${n === 1 ? `, ${detail}` : ', and maybe others'}) used up ${n === 1 ? 'its' : 'their'} tries and ${n === 1 ? 'was' : 'were'} closed with the work undone. The error is on each job row.`, 3600_000)
}

/** How long work may wait for a free worker before the owner hears: the autoscaler should have added copies by then. */
export const QUEUE_ALERT_MS = 5 * 60_000

/** Tells the owner, once an hour, when the oldest job that could run has waited too long. Returns its age. */
export async function watchQueue(): Promise<number> {
  const ms = await jobs.oldestWaitingMs()
  if (ms > QUEUE_ALERT_MS) {
    console.error(`[worker] the oldest waiting job has waited ${Math.round(ms / 1000)} s`)
    const { alertOwner } = await import('./safety/alerts.ts')
    await alertOwner('queue-old', `Work is waiting too long: the oldest job a worker could take has waited ${Math.round(ms / 60_000)} min. Check the workers and the autoscaler.`, 3600_000)
  }
  return ms
}

/** How long a running task may go without a change and without a run before it is taken as stranded. */
export const STRANDED_AFTER_MS = 10 * 60_000

/** Fails running tasks nothing is running, and tells their people (see tasks.failStranded). Returns how many. */
export async function sweepStranded(): Promise<number> {
  const stuck = await tasks.failStranded(STRANDED_AFTER_MS)
  if (stuck.length) console.warn(`[worker] ${stuck.length} running task(s) had nothing running them; failed and their people told`)
  return stuck.length
}

export async function reportOrphans() {
  for (const job of await jobs.orphanedTasks()) {
    // Closed first, and only by one caller, so the person is told once.
    if (await jobs.close(job.id)) await reportOrphan(job)
  }
  // Any other job whose worker died on its last try is closed too. A reply that ends that way leaves the person
  // who wrote with nothing, so they are told, as when the last try fails (see gaveUp).
  const dead = await jobs.closeDead()
  if (dead.length) await deadJobs(dead.length, dead[0]!.kind, 'their worker stopped on the last try')
  for (const job of dead) {
    if (job.kind === 'agent_turn' && job.userId) await gaveUp(job.userId, job.createdAt, { again: !!(job.payload as { again?: boolean } | null)?.again }).catch((e) => console.error('[worker] gave up', String(e).slice(0, 160)))
    if (job.kind === 'inbound') await deadInbound(job)
  }
}

/** A check's verdict. `eventId` names the calendar event a `prep` doc is for. */
type Verdict = { worth: boolean; reason: string; kind?: Kind; eventId?: string }
type Check = (userId: string, now: Date) => Promise<Verdict>

/**
 * The check-in pass, sized so everyone due is reached. At a million people in one time zone, each may be
 * considered once a quiet spell (4 hours) during their 12 hours of day: at most a million every 4 hours, about
 * 70 a second. The leader takes 5,000 at a time (IMPULSE_INITIATIVE_BATCH), every minute, and keeps taking while
 * batches come back full, for up to 10 s: one batch a minute alone is 83 a second. People taken but not due
 * (at night, or spoken to lately) are moved on to when they could be, so each is read about once a spell.
 *
 * Each person is then a job for any copy's workers: a call to a fast model, a second or two. 70 a second keeps
 * about 140 workers busy, two or three copies' worth. Their jobs wait behind replies (priority 1) and do not
 * add copies, so on a busy day they run late, and one that runs outside the person's day does nothing.
 */
export const INITIATIVE_EVERY_MS = 60_000
export const initiativeBatch = () => Number(process.env.IMPULSE_INITIATIVE_BATCH) || 5_000

/**
 * The evening pass. Everyone's evening is the same hour of their own clock, so at a million people in one zone
 * a million fall due between 20:00 and 21:00: about 280 a second for that hour. The leader takes 5,000 at a
 * time every 15 s, more while batches come back full: one batch per pass alone is 330 a second. Each person is
 * a job of one fast-model call, so that hour needs about 400 workers, six or seven copies. A job that runs after
 * the person's 20:00 hour has passed does nothing, as the pass never looked at anyone outside it.
 */
export const EVENING_EVERY_MS = 15_000
export const EVENING_BATCH = 5_000

/**
 * Whether to raise something with this person now: a cheap model looks at what is known and decides. Only then
 * is the main agent woken (and the send policy still caps how often it may speak first). True when it woke them.
 */
export async function considerInitiative(userId: string, now: Date, check: Check = initiativeCheck): Promise<boolean> {
  // A message the send would hold back (the day's ceiling is reached) is not worth deciding on, nor a reply turn to
  // write it. Check-ins that went unanswered hold nothing back: most need no answer (agent/policy.ts).
  const held = await heldBackNow(userId, now)
  if (held) {
    await events.note(userId, 'initiative_check', { reason: `held back (${held})` }, now)
    await ceilingReached()
    return false
  }
  const verdict = await check(userId, now)
  // What they have chosen to hear decides, not the model: a kind they turned down is noted and not sent.
  const turnedDown = verdict.worth && !mayRaise(verdict.kind, prefsOf(await users.byId(userId)))
  if (verdict.worth && !turnedDown) {
    await events.add(userId, 'initiative', { reason: verdict.reason, ...(verdict.kind ? { kind: verdict.kind } : {}), ...(verdict.eventId ? { eventId: verdict.eventId } : {}) })
    return true
  }
  // Nothing of theirs is waiting, so this quiet moment can carry the suggestion to bring the people they plan
  // with: by a fixed rule, not the model's judgement, and only until it has reached them.
  const who = await users.byId(userId)
  const people = who && mayRaise('people', prefsOf(who)) ? await peopleNudge(who, now) : undefined
  if (people) {
    await events.add(userId, 'initiative', { reason: people, kind: 'people' })
    return true
  }
  await events.note(userId, 'initiative_check', { reason: verdict.reason, ...(turnedDown ? { held: verdict.kind } : {}) }, now)
  return false
}

/**
 * The day's ceiling on check-ins was reached for someone (agent/policy.ts MOST_CHECKINS_A_DAY). No ordinary day
 * does that, so the people who run Impulse are told, once a day, and not in their night: it is a sign of a fault,
 * and nothing they must do before morning.
 */
async function ceilingReached() {
  const { alertOwner } = await import('./safety/alerts.ts')
  const { MOST_CHECKINS_A_DAY } = await import('./agent/policy.ts')
  await alertOwner('checkin-ceiling', `Impulse reached the ceiling of ${MOST_CHECKINS_A_DAY} check-ins in a day for one person, which no ordinary day does. Something may be making it check in too often, so look at that person's check-ins in the admin page.`, undefined, { canWait: true })
}

/** Why a message Impulse starts would be held back for this person now (outbox.ts heldBack), or undefined. */
async function heldBackNow(userId: string, now: Date) {
  const u = await users.byId(userId)
  return u ? (await import('./agent/outbox.ts')).heldBack(u, now) : undefined
}

/** Queues a check-in job for each person due one (see INITIATIVE_EVERY_MS). Returns how many it queued. */
export async function queueInitiative(now = new Date(), batch = initiativeBatch()) {
  return (await drain('initiative', (limit) => queueQuiet(new Date(now.getTime() - INITIATIVE_QUIET_MS), now, limit), batch)).queued
}

/**
 * The check-in pass run to the end here and now, several at once, instead of queueing jobs: for scripts and
 * tests. Returns how many it woke.
 */
export async function initiative(now = new Date(), check: Check = initiativeCheck, limit = initiativeBatch()) {
  // Taken and marked in the database, in their daytime only, longest-waiting first (see quietUsers).
  const batch = await quietUsers(new Date(now.getTime() - INITIATIVE_QUIET_MS), now, limit)
  let woke = 0
  await inParallel(batch, 16, async (u) => {
    try {
      if (await considerInitiative(u.id, now, check)) woke++
    } catch (err) {
      console.error('[initiative]', u.id, String(err).slice(0, 160))
    }
  })
  return woke
}

/**
 * A job queued by a pass for one person (`at` is when the pass took them). It does nothing when it runs too
 * late to matter (`stillDue` is false now), or when it is a retry and an earlier try already got as far as
 * writing what it decided, so the person never hears twice.
 */
async function personJob(job: Job, stillDue: (timeZone: string, now: Date) => boolean, run: (userId: string, now: Date) => Promise<unknown>) {
  const u = job.userId ? await users.byId(job.userId) : undefined
  if (!u || u.status !== 'active') return
  const at = new Date(Number((job.payload as { at?: number }).at) || 0)
  const now = clock.now()
  if (!stillDue(u.timeZone, now)) {
    // Dropped, not failed: said in the log, and to the owner once a day, since it means the workers are behind.
    console.warn(`[${job.kind}] ${u.id.slice(0, 8)}: ran ${Math.round((now.getTime() - at.getTime()) / 60_000)} min after it was queued, past its moment; dropped`)
    const { alertOwner } = await import('./safety/alerts.ts')
    await alertOwner(`late:${job.kind}`, `${job.kind} jobs are running too late to matter and are being dropped: the workers are behind.`)
    return
  }
  if (job.attempts > 1 && ((await events.lastInitiative(u.id)) ?? new Date(0)) >= at) return
  await run(u.id, now)
}

/** The time the person jobs judge their moment by. Tests set it, so a run that crosses an hour is not a failure. */
export const clock = { now: () => new Date() }

/** The evening look for one person: at most one light check-in, if they want them. True when it woke them. */
export async function considerEvening(u: { id: string; timeZone: string }, now: Date, check: Check = eveningCheck): Promise<boolean> {
  const prefs = prefsOf(await users.byId(u.id))
  // Nobody is asked to decide about check-ins they have turned off.
  if (!mayRaise('night_before', prefs) && !mayRaise('weekend', prefs)) return false
  // As the check-in pass: at the day's ceiling nothing is decided. Noted, so that an evening that said nothing
  // about tomorrow leaves a trace of why (one once left none).
  const held = await heldBackNow(u.id, now)
  if (held) {
    await events.note(u.id, 'initiative_check', { reason: `held back (${held})`, evening: true }, now)
    await ceilingReached()
    return false
  }
  const verdict = await check(u.id, now)
  const thursday = new Intl.DateTimeFormat('en-US', { timeZone: u.timeZone, weekday: 'long' }).format(now) === 'Thursday'
  const ok = verdict.worth && !!verdict.kind && mayRaise(verdict.kind, prefs) && (verdict.kind !== 'weekend' || thursday)
  if (ok) {
    await events.add(u.id, 'initiative', { reason: verdict.reason, kind: verdict.kind })
    return true
  }
  await events.note(u.id, 'initiative_check', { reason: verdict.reason, evening: true }, now)
  return false
}

/** Queues an evening job for each person whose evening it is (see EVENING_EVERY_MS). Returns how many. */
export async function queueEvenings(now = new Date(), batch = EVENING_BATCH) {
  return (await drain('evening', (limit) => queueEvening(now, limit), batch)).queued
}

/** The evening pass run to the end here and now, instead of queueing jobs: for scripts and tests. */
export async function evening(now = new Date(), check: Check = eveningCheck, limit = EVENING_BATCH) {
  let woke = 0
  await inParallel(await eveningUsers(now, limit), 16, async (u) => {
    try {
      if (await considerEvening(u, now, check)) woke++
    } catch (err) {
      console.error('[evening]', u.id, String(err).slice(0, 160))
    }
  })
  return woke
}

export async function initiativeCheck(userId: string, now: Date): Promise<Verdict> {
  const u = (await users.byId(userId))!
  // The day ahead and the docs already made for it, so a doc worth making before a meeting is seen, and never made twice.
  const { todayLines } = await import('./agent/today.ts')
  const ahead = await todayLines(u, now, 36)
  const mem = await memory.latest(userId, 25)
  // Far enough back to still see what was asked yesterday, on a call or in chat.
  const recent = await messages.recent(userId, 40) // oldest first
  const sched = await schedules.active(userId, 10)
  const waiting = await loops.waiting(userId)
  const work = (await tasks.recent(userId, 6)).map((t) => `- "${t.title}": ${t.status}${t.status === 'failed' && t.result ? ` (${String(t.result).slice(0, 140)})` : ''}`)
  const last = recent.at(-1)?.createdAt
  const quietHours = last ? Math.round((now.getTime() - last.getTime()) / 3600_000) : undefined
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: u.timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(now)
  const lines = [
    `Local time: ${local}.${quietHours !== undefined ? ` Last exchange: about ${quietHours} hours ago.` : ''}`,
    'Memory:',
    mem.map((m) => `- [${m.kind}] ${m.text}`).join('\n') || '(none)',
    'Schedules:',
    sched.map((s) => `- ${s.title}`).join('\n') || '(none)',
    'Waiting on them for:',
    waiting.map((l) => `- ${l.need} (about: ${l.about})`).join('\n') || '(nothing)',
    'Recent work for them:',
    work.join('\n') || '(none)',
    'Their calendar for the next 36 hours:',
    ahead.calendar.join('\n') || '(no calendar connected, or nothing on it)',
    'Docs you already made them this week:',
    ahead.docs.join('\n') || '(none)',
    'Conversation (oldest first):',
    recent.map((m) => `${m.direction === 'in' ? 'Them' : 'You'}: ${String(m.body ?? '').replace(/\s+/g, ' ').slice(0, 220)}`).join('\n') || '(none)',
  ]
  const v = await decide<{ worth: boolean; kind: Kind | 'none'; reason: string; event_id?: string }>({
    userId,
    purpose: 'initiative_check',
    model: config.models.fast,
    system: INITIATIVE_RULE,
    input: lines.join('\n'),
    schema: { type: 'object', properties: { worth: { type: 'boolean' }, kind: { type: 'string', enum: ['work', 'time_sensitive', 'mail', 'follow_up', 'idea', 'prep', 'none'] }, reason: { type: 'string', description: 'Exactly what to do or raise, in one line, or why not.' }, event_id: { type: 'string', description: 'For prep: the id of the event the doc is for, as listed.' } }, required: ['worth', 'kind', 'reason'], additionalProperties: false },
  })
  if (v.worth && v.kind === 'prep') {
    // Held in code, not left to the model: the event must be one of theirs ahead, and have no doc yet.
    const event = ahead.events.find((e) => e.id && e.id === v.event_id)
    if (!event) return { worth: false, reason: `prep without an event listed ahead (${v.reason})` }
    const { pages } = await import('./pages/pages.ts')
    if (await pages.docFor(userId, event.id!)) return { worth: false, reason: `prep for "${event.title}", which already has a doc` }
    if (await pages.unread(userId)) return { worth: false, reason: `prep for "${event.title}", but the last docs made unasked went unread` }
    return { worth: true, kind: 'prep', reason: v.reason, eventId: event.id! }
  }
  return { worth: v.worth && v.kind !== 'none', reason: v.reason, ...(v.kind !== 'none' ? { kind: v.kind } : {}) }
}

export async function eveningCheck(userId: string, now: Date): Promise<{ worth: boolean; reason: string; kind?: Kind }> {
  const u = (await users.byId(userId))!
  const day = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: u.timeZone, ...o }).format(d)
  const tomorrow = new Date(now.getTime() + 24 * 3600_000)
  // Tomorrow's calendar, when one is connected; what is known from their mail and bookings either way.
  let calendar = ''
  const { connected } = await import('./connect/oauth.ts')
  if (await connected(userId, 'google').catch(() => false)) {
    // From the calendar's copy while its Calendar push is live, otherwise from Google (connect/calsync.ts).
    const { upcomingEvents } = await import('./connect/calsync.ts')
    const evs = await upcomingEvents(userId, now, new Date(now.getTime() + 36 * 3600_000), { max: 20, timeZone: u.timeZone }).catch(() => [])
    calendar = evs.map((e) => `- ${e.start}: ${e.title}${e.location ? ` @ ${e.location}` : ''}${e.repeats ? ' (repeats)' : ''}`).join('\n')
  }
  const known = await memory.observations(userId, 40)
  const recent = await messages.recent(userId, 30)
  const v = await decide<{ worth: boolean; kind: 'night_before' | 'weekend' | 'none'; reason: string }>({
    userId,
    purpose: 'evening_check',
    model: config.models.fast,
    system: EVENING_RULE,
    input: [
      `Now: ${day(now, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}. Tomorrow is ${day(tomorrow, { weekday: 'long', day: 'numeric', month: 'long' })}.`,
      `Their calendar, from now to the end of tomorrow:\n${calendar || '(no calendar connected, or nothing on it)'}`,
      `What is known from their mail and bookings:\n${known.map((o) => `- ${o.text}`).join('\n') || '(nothing)'}`,
      `Conversation (oldest first):\n${recent.map((m) => `${m.direction === 'in' ? 'Them' : 'You'}: ${String(m.body ?? '').replace(/\s+/g, ' ').slice(0, 200)}`).join('\n') || '(none)'}`,
    ].join('\n\n'),
    schema: { type: 'object', properties: { worth: { type: 'boolean' }, kind: { type: 'string', enum: ['night_before', 'weekend', 'none'] }, reason: { type: 'string' } }, required: ['worth', 'kind', 'reason'], additionalProperties: false },
  })
  return { worth: v.worth && v.kind !== 'none', reason: v.reason, ...(v.kind !== 'none' ? { kind: v.kind } : {}) }
}

/**
 * When Impulse should speak first. It used to say "most of the time the answer is false", and over a day and
 * a half with an unfinished order, a flight check-in asked for on a call and a failed order, it said nothing.
 */
export const INITIATIVE_RULE = `You decide whether a personal assistant should message its person right now, without being asked. It messages first only when there is a reason to, and it would rather mention something with a clock on it twice than let the deadline pass in silence. It stays quiet when the matter is not worth interrupting them for.

Say worth=true, with its kind, only for one of these:
- work: something they asked for failed or stalled the last time you spoke, and hours have passed (telling them it failed is not the same as coming back to it: offer another try or another way). Or something they asked you to find or arrange is still waiting on their choice or their go-ahead, and it has a date in the next few days that will not wait (a hotel, a flight or a train, a table, tickets: these sell out and their prices move). Options you sent that they have not chosen from are an open item, not a finished one, even though your last message already asked. Once a few hours have passed in silence, come back to it: name the date and the one thing you need from them ("Still thinking about Udaipur? 2 Dec is close, so tell me which hotel and I'll take it from there"). Once only: if you have already come back to it and they have not answered, leave it, unless its date is now today or tomorrow.
- time_sensitive: something where waiting would cost them money, a deadline or their reputation, and it is not done and has a time on it today or tomorrow, or within the few days it needs: a bill or a payment due, a registration or an offer closing, a booking about to lapse, a check-in that has opened, a clash in the next day or two. Raise it now, with the next step or the one thing needed from them, even if it was mentioned before: the time on it is the reason. Once on the day before it is due and once on the day itself, each said as what it is (the last call, then that it is due today). Never twice on one day, and never once its day has passed.
- mail: ${MAIL_WORTH_RAISING}
- follow_up: something you helped them with has just happened (a flight landed, an appointment, an exam or an interview was today, an arrival form was used at immigration): a short, warm follow-up once it is over ("Welcome back. Hope immigration went smoothly"). Once, and only for things you actually helped with.
- prep: an event in the next 36 hours that matters to them (a meeting or a call with someone outside their routine, an interview, a pitch, an exam, a trip) where a short doc would help them walk in ready: what is known about it from their calendar and mail, and what to ask or bring. Give its event_id, exactly as listed. Never for an event that already has a doc listed under "Docs you already made them this week", a routine one (a standup, a class, a repeating slot), or anything medical, legal or intimate.
- idea: one specific, useful thing to offer that fits what is known about them and the moment (their plans, something they mentioned wanting). Rare. Never a guess from habit that they might want to order or buy something ("snack run tonight?"), and never small talk.

Their weekend plans and a note about what tomorrow holds are handled separately, in the evening: do not raise those here.

Say worth=false (kind none) for everything else, and in particular: newsletters, promotions, digests, shipping and delivery alerts; routine updates with nothing for them to do; their unsent drafts or old threads; anything about their money or accounts beyond what they asked you to do; an optional offer of yours they did not take up; small talk; when the last exchange was within the past hour or two and nothing has changed since; when the only candidate is already listed under "Waiting on them for" (that is followed up separately) and has no time on it; anything that already has its own reminder listed under Schedules (the reminder raises it at its time); or when they asked not to be contacted.

In reason, say in one line exactly what to do or raise, most pressing first.`

/**
 * The evening pass: the two light check-ins, and nothing else. It runs once a day in the person's evening,
 * whether or not they have been quiet, because both are about a moment (the night before; Thursday evening),
 * not about silence.
 */
export const EVENING_RULE = `It is evening for the person a personal assistant works for. You decide whether it should send them one of its two light check-ins tonight. There are only these two.

- night_before: tomorrow has something on it they would want to walk into prepared: an appointment, a booking, a flight or a train, a meeting with someone, something due. A short note: what it is and when, and the one thing you could take off their plate for it if there is one (a cab, directions, a document to have ready). Name it the way a lock screen can show it: anything medical, mental-health, legal, intimate or about money trouble is only "an appointment" or "a meeting" with its time, never what it is for. Not for the routine things of every day or every week (a daily stand-up, the gym), not for something you already spoke about today, and not when tomorrow is empty.
- weekend: only when today is Thursday. One line asking about their weekend, with one concrete suggestion that fits what is known about them. Not if the weekend has already come up in the conversation this week, and not if they have something booked for it that you know of (then there is nothing to ask).

If both fit, choose night_before. Say worth=false (kind none) otherwise. In reason, say in one line exactly what to say or raise.`

// Periodic work other modules add (observations, watches, the waitlist), each at its own interval.
// The list lives in its own module with no imports, so a module can register while this one is still loading.
export { onTick }

// Rows past their use are removed every hour, on the leading copy (see db/retention.ts). Like every pass, it is
// started only when no copy is running it (passes.ts), so passes never overlap, however long one takes.
onTick('retention', 60 * 60_000, async () => {
  if (process.env.IMPULSE_RETENTION === '0') return
  await (await import('./db/retention.ts')).retentionTick()
})

let stopping = false

/** Tells a person, at most once a day, that Impulse is over its budget and will answer later. */
async function busyNotice(userId: string) {
  try {
    const { allow, windows } = await import('./safety/limits.ts')
    if (!(await allow(`busy:${userId}`, 1, windows.DAY))) return
    const u = await users.byId(userId)
    if (!u) return
    const { sendToUser } = await import('./agent/outbox.ts')
    await sendToUser(u, { kind: 'text', text: "I'm at my limit for the moment, so I'm slower than usual. I have your message and will get to it as soon as I can." }, { origin: 'reply' })
  } catch (e) {
    console.error('[worker] busy notice not sent:', String(e).slice(0, 160))
  }
}

/**
 * How many jobs one copy runs at once. A worker spends nearly all its time waiting for the model, so this is
 * far above the number of processor cores: measured with a stand-in model (scripts/load/throughput.ts), one
 * copy with 64 workers answered 9.3 messages a second at 22% of one core and 530 MB, against 3 a second with 16.
 */
export const DEFAULT_WORKERS = 64

/**
 * How often idle workers ask for work with no wake (db/wake.ts): for a wake that was lost, and for a job whose worker
 * died, which nothing announces. While this copy cannot listen for wakes, they ask every quarter second as before.
 */
export const CLAIM_POLL_MS = () => Number(process.env.IMPULSE_CLAIM_POLL_MS) || 5_000
/** How many jobs one claim takes at most, for a copy with that many workers free. */
const CLAIM_BATCH = 16

/** A pass the leading copy runs every `everyMs`: the worker's own, and those other modules add (ticks.ts). */
export type Pass = { name: string; everyMs: number; last: number; run: () => Promise<unknown> }

/**
 * Starts each pass whose time has come, on the leading copy only, in the background so this copy keeps taking
 * work while it runs. A pass still running (here, or on a copy that led a moment ago) is not started again:
 * runPass skips it, and it runs at its next turn after it has finished.
 */
export async function runDue(passes: Pass[], now = Date.now(), leads: () => Promise<boolean> = () => leading().catch(() => false)): Promise<string[]> {
  const due = passes.filter((p) => now - p.last >= p.everyMs)
  if (!due.length) return []
  for (const p of due) p.last = now
  const lead = await leads()
  liveness.leads(lead, passes, now)
  if (!lead) return []
  for (const p of due) void runPass(p.name, p.run, deadlineFor(p.everyMs)).catch((e) => console.error(`[${p.name}]`, e))
  return due.map((p) => p.name)
}

/**
 * How many of a copy's workers bulk work may hold at once (IMPULSE_BULK_SHARE of them, three quarters unless set).
 * Bulk work (syncs of pushed mail, the daily reads, habits) can hold a worker for the length of a model call; without
 * a share kept back, a wave of it would fill every worker and a person's reply would wait for one to end. So a
 * quarter is always left for what a person waits on, even when nothing else is queued: that is the point. At least
 * one, so a small copy still runs bulk work, and one fewer than all when there is more than one.
 */
export function bulkSlots(concurrency: number): number {
  const share = Number(process.env.IMPULSE_BULK_SHARE)
  const n = Math.floor(concurrency * (share > 0 && share <= 1 ? share : 0.75))
  return concurrency <= 1 ? 1 : Math.min(concurrency - 1, Math.max(1, n))
}

export async function workLoop(concurrency = Number(process.env.IMPULSE_WORKERS) || DEFAULT_WORKERS) {
  const running = new Set<Promise<void>>()
  const taskSlots = Math.max(1, Math.floor(concurrency * (Number(process.env.IMPULSE_TASK_SHARE) || 0.5)))
  const bulkRoom = bulkSlots(concurrency)
  let tasksRunning = 0
  let lastBeat = 0
  let lastScaleLog = 0
  const { scaleOnce, scalingOn } = await import('./autoscaler.ts')
  const { beat, leave, sweepReplicas } = await import('./replicas.ts')
  const { liveCalls } = await import('./voice/calls.ts')
  const { listener } = await import('./db/listen.ts')
  const { JOBS_CHANNEL, jobsQueued, waker } = await import('./db/wake.ts')
  // Woken when a job is queued on any copy, and at once when the listening connection comes back after missing some.
  const unlisten = listener.subscribe(JOBS_CHANNEL, (payload) => waker.heard(payload), () => waker.wake())
  void listener.ready().catch((e) => console.warn('[worker] not listening for jobs yet; asking every quarter second meanwhile:', String(e).slice(0, 160)))
  /** When this copy last asked for work, and the wakes it had heard by then. */
  let asked = 0
  let heard = -1
  let more = true
  // What this copy runs that more copies would help: not bulk work, which never adds copies (autoscaler.ts look).
  const say = () => beat({ running: runningForScale(), capacity: concurrency, calls: liveCalls(), draining: stopping }).catch((e) => console.error('[replica]', String(e).slice(0, 160)))
  // Work that must happen once, however many copies of the app are running: only the leading copy does it,
  // and it asks whether it still leads each time (see leader.ts).
  const pass = (name: string, everyMs: number, run: () => Promise<unknown>): Pass => ({ name, everyMs, last: 0, run })
  const own: Pass[] = [
    pass('schedules', SCHEDULES_EVERY_MS, () => queueSchedules()),
    pass('nudges', 15_000, () => sendNudges()),
    pass('let-go', 15_000, () => letGo()),
    pass('orphans', 15_000, () => reportOrphans()),
    pass('queue-age', 60_000, () => watchQueue()),
    pass('stranded-tasks', 60_000, () => sweepStranded()),
    ...(process.env.IMPULSE_INITIATIVE !== '0' ? [pass('initiative', INITIATIVE_EVERY_MS, () => queueInitiative()), pass('evening', EVENING_EVERY_MS, () => queueEvenings())] : []),
    pass('zones', 6 * 3600_000, () => reportUnknownZones()),
    pass('replicas', 6 * 3600_000, () => sweepReplicas()),
    ...(scalingOn() ? [pass('scale', 30_000, async () => {
      const did = await scaleOnce()
      // Changes are always logged; the steady state once every ten minutes.
      if (did.includes('->') || did.includes('refused') || did.includes('waiting for them') || Date.now() - lastScaleLog > 10 * 60_000) {
        lastScaleLog = Date.now()
        console.log(`[scale] ${did}`)
      }
    })] : []),
  ]
  /** One pass of the loop. True when a job was taken, so the next pass follows at once. */
  const turn = async (): Promise<boolean> => {
    const now = Date.now()
    if (now - lastBeat > 10_000) {
      lastBeat = now
      void say()
    }
    await runDue([...own, ...ticks], now)
    runCopyTicks(now)
    const free = concurrency - running.size
    // Idle workers ask for work only when woken, when the last claim came back full, or every few seconds anyway.
    if (free > 0 && (more || waker.generation() !== heard || now - asked >= (listener.up() ? CLAIM_POLL_MS() : 250))) {
      const seen = waker.generation()
      asked = now
      // A task holds its worker for minutes (a browser at work); a reply for seconds. Tasks may take at most
      // half the workers, so a burst of them can never leave replies waiting.
      const want = Math.min(free, CLAIM_BATCH)
      const got = await timed(claimSeconds, {}, jobs.claimMany(WORKER, want, { tasks: Math.max(0, taskSlots - tasksRunning), bulk: Math.max(0, bulkRoom - bulkBusy) }))
      heard = seen
      // Anything taken means more may wait: a batch comes back short not only when the queue is empty but when the
      // claim kept one reply and one task per person, or no more tasks than there was room for.
      more = got.length > 0
      for (const job of got) {
        busy++
        const isTask = job.kind === 'task_run'
        if (isTask) tasksRunning++
        const isBulk = (job.priority ?? 0) >= BULK
        if (isBulk) bulkBusy++
        const p = runJob(job).finally(() => {
          running.delete(p)
          busy--
          if (isTask) tasksRunning--
          if (isBulk) bulkBusy--
          // A worker is free, and the job's end may have let another go (the person's next reply, their next task).
          // A copy that is stopping takes nothing more, so it tells the others instead.
          if (stopping) jobsQueued()
          else waker.wake()
        })
        running.add(p)
      }
      return got.length > 0
    }
    return false
  }
  // The database going away for a moment (a restart, a move, a network blink) must not end this loop: an
  // error here once took the whole process down, and with it every page and call. It is logged, the loop
  // waits a little longer each time (up to five seconds), and carries on when the database is back.
  let failures = 0
  liveness.loopTurned()
  while (!stopping) {
    try {
      const took = await turn()
      liveness.loopTurned()
      if (took) continue
      failures = 0
    } catch (err) {
      failures++
      if (failures === 1 || failures % 20 === 0) console.error(`[worker] the loop hit an error (${failures} in a row); carrying on:`, String(err instanceof Error ? err.message : err).slice(0, 200))
      await new Promise((r) => setTimeout(r, Math.min(5000, 250 * failures)))
      continue
    }
    // The quarter-second turn runs the periodic passes and the heartbeat; it asks the database nothing by itself.
    await waker.sleep(running.size >= concurrency ? 500 : 250)
  }
  // Asked to stop: let another copy lead at once, say so, finish what is running, and take our line away.
  await stopLeading()
  await say()
  await Promise.allSettled(running)
  await closePassLocks()
  await unlisten()
  await leave().catch(() => {})
}

export function stopWorker() {
  stopping = true
  liveness.loopStopping()
  leaving.now = true
}

/** How many jobs this copy is running right now, and how many of them are bulk work. */
let busy = 0
let bulkBusy = 0
export const runningJobs = () => busy
/** The jobs this copy runs that count as load for the autoscaler: all but bulk work. */
export const runningForScale = () => busy - bulkBusy


if (import.meta.main) {
  ;(await import('./crash.ts')).guardProcess()
  process.on('SIGTERM', stopWorker)
  process.on('SIGINT', stopWorker)
  await import('./routes.ts') // the vault, connectors and others wire themselves in
  console.log(`[worker] ${WORKER} started`)
  await workLoop()
}

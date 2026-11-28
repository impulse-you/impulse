// The background process: runs jobs (agent wakes, tasks), fires schedules,
// sends the waiting-on-you nudge, reports interrupted tasks, and runs the
// initiative loop that lets the agent start conversations on its own.
import { onTick, ticks } from './ticks.ts'
import { REPLICA, leaving } from './replica.ts'
import { leading, stopLeading } from './leader.ts'
import { events, jobs, memory, messages, quietUsers, schedules, tasks, users, type Job } from './db/repo.ts'
import { agentTurn } from './agent/turn.ts'
import { reportOrphan, runTask } from './agent/task.ts'
import { claimSchedule } from './agent/tools.ts'
import { decide, SpendCapReached } from './agent/claude.ts'
import { localHour } from './agent/policy.ts'
import { config } from './config.ts'

const WORKER = REPLICA
export const NUDGE_AFTER_MS = 30 * 60_000
const INITIATIVE_QUIET_MS = 4 * 3600_000

/** Job kinds other modules handle (observations, connectors, voice). */
const handlers = new Map<string, (job: Job, beat: () => Promise<void>) => Promise<void>>()
export function onJob(kind: string, f: (job: Job, beat: () => Promise<void>) => Promise<void>) {
  handlers.set(kind, f)
}

export async function runJob(job: Job): Promise<void> {
  const beat = () => jobs.heartbeat(job.id).then(() => {})
  const timer = setInterval(() => void beat(), 30_000)
  try {
    if (job.kind === 'agent_turn' && job.userId) await agentTurn(job.userId, new Date(), undefined, job.attempts, { waited: !!(job.payload as { slow?: boolean } | null)?.slow })
    else if (job.kind === 'task_run') await runTask(job, beat)
    else {
      const h = handlers.get(job.kind)
      if (!h) throw new Error(`no handler for job ${job.kind}`)
      await h(job, beat)
    }
    await jobs.done(job.id)
  } catch (err) {
    console.error(`[worker] ${job.kind} ${job.id} failed:`, err)
    if (err instanceof SpendCapReached) {
      await jobs.failed(job.id, String(err), 3600_000)
      // Not silence: one plain line a day, sent without a model, so they know it is us and not them.
      if (job.userId && (job.kind === 'agent_turn' || job.kind === 'task_run')) await busyNotice(job.userId)
    }
    else await jobs.failed(job.id, String(err), 30_000 * 2 ** job.attempts)
  } finally {
    clearInterval(timer)
  }
}

/** Fires due schedules as timer events on the owner's agent. */
export async function fireSchedules(now = new Date()) {
  const due = await schedules.due(now)
  for (const s of due) {
    // Only the caller that moves it on fires it: another copy that saw it due at the same moment does not.
    if (!s.nextRunAt || !(await claimSchedule(s.id, s.nextRunAt, s.cron, s.timeZone, now))) continue
    await events.add(s.userId, 'timer', { scheduleId: s.id, kind: s.kind, title: s.title, instructions: (s.payload as { instructions?: string } | null)?.instructions })
  }
  return due.length
}

/** One reminder ~30 minutes after a task started waiting on the person, never more (R9.10). */
export async function sendNudges() {
  const waiting = await tasks.needingNudge(NUDGE_AFTER_MS)
  for (const t of waiting) {
    const user = await users.byId(t.userId)
    // Only if the person has not written since the task started waiting.
    // Marked first, and only by one caller: the nudge is sent once however many copies are looking.
    if (!(await tasks.claimNudge(t.id))) continue
    if (user?.lastUserMsgAt && user.lastUserMsgAt > t.updatedAt) continue
    await events.add(t.userId, 'nudge', { taskId: t.id, title: t.title, waitingFor: t.waitingFor, replyTo: t.startedBy })
  }
  return waiting.length
}

export async function reportOrphans() {
  for (const job of await jobs.orphanedTasks()) {
    // Closed first, and only by one caller, so the person is told once.
    if (await jobs.close(job.id)) await reportOrphan(job)
  }
}

/**
 * The initiative loop. For people who have been quiet for a few hours, in
 * their daytime, a cheap model looks at what is known and decides whether
 * there is something worth raising. Only then is the main agent woken (and
 * the send policy still caps how often it may speak first).
 */
export async function initiative(now = new Date(), check = initiativeCheck) {
  const candidates = await quietUsers(new Date(now.getTime() - INITIATIVE_QUIET_MS))
  let woke = 0
  for (const u of candidates) {
    const h = localHour(now, u.timeZone)
    if (h < 9 || h >= 21) continue
    if (u.lastCheck && now.getTime() - u.lastCheck.getTime() < INITIATIVE_QUIET_MS) continue
    const verdict = await check(u.id, now)
    if (verdict.worth) {
      await events.add(u.id, 'initiative', { reason: verdict.reason })
      woke++
    } else {
      await events.note(u.id, 'initiative_check', { reason: verdict.reason }, now)
    }
  }
  return woke
}

async function initiativeCheck(userId: string, now: Date): Promise<{ worth: boolean; reason: string }> {
  const u = (await users.byId(userId))!
  const mem = await memory.latest(userId, 25)
  const recent = (await messages.recent(userId, 12)).reverse()
  const sched = await schedules.active(userId, 10)
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: u.timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(now)
  return decide<{ worth: boolean; reason: string }>({
    userId,
    purpose: 'initiative_check',
    model: config.models.fast,
    system: 'You decide whether a personal assistant should act or message its person right now, unprompted. Say worth=true only for something concrete and useful now: something of theirs that is due today or very soon and that the assistant could get done or must warn them about, a timely offer that fits what is known about them and the moment (their local day and time), a finding, something they would thank you for. Not small talk, not repeating what was just discussed or already handled. Most of the time the answer is false.',
    input: `Local time: ${local}.\nMemory:\n${mem.map((m) => `- [${m.kind}] ${m.text}`).join('\n') || '(none)'}\nSchedules:\n${sched.map((s) => `- ${s.title}`).join('\n') || '(none)'}\nRecent messages (newest first):\n${recent.map((m) => `- ${m.direction === 'in' ? 'Them' : 'Assistant'}: ${(m.body ?? '').slice(0, 200)}`).join('\n')}`,
    schema: { type: 'object', properties: { worth: { type: 'boolean' }, reason: { type: 'string', description: 'What to do or raise, in one line, or why not.' } }, required: ['worth', 'reason'], additionalProperties: false },
  })
}

// Periodic work other modules add (observations, watches, the waitlist), each at its own interval.
// The list lives in its own module with no imports, so a module can register while this one is still loading.
export { onTick }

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

export async function workLoop(concurrency = Number(process.env.IMPULSE_WORKERS ?? 4)) {
  const running = new Set<Promise<void>>()
  let lastTick = 0
  let lastInitiative = 0
  let lastSweep = 0
  let lastBeat = 0
  let lastScale = 0
  let lastScaleLog = 0
  const { scaleOnce, scalingOn } = await import('./autoscaler.ts')
  const { beat, leave, sweepReplicas } = await import('./replicas.ts')
  const { liveCalls } = await import('./voice/calls.ts')
  const say = () => beat({ running: busy, capacity: concurrency, calls: liveCalls(), draining: stopping }).catch((e) => console.error('[replica]', String(e).slice(0, 160)))
  /** One pass of the loop. True when a job was taken, so the next pass follows at once. */
  const turn = async (): Promise<boolean> => {
    const now = Date.now()
    if (now - lastBeat > 10_000) {
      lastBeat = now
      void say()
    }
    // Work that must happen once, however many copies of the app are running: only the leading copy does it,
    // and it asks whether it still leads each time (see leader.ts).
    if (now - lastTick > 15_000) {
      lastTick = now
      if (await leading().catch(() => false)) await Promise.allSettled([fireSchedules(), sendNudges(), reportOrphans()])
    }
    for (const t of ticks) {
      if (now - t.last < t.everyMs) continue
      t.last = now
      if (await leading().catch(() => false)) void t.run().catch((e) => console.error(`[${t.name}]`, e))
    }
    if (now - lastSweep > 6 * 3600_000) {
      lastSweep = now
      if (await leading().catch(() => false)) {
        void import('./safety/limits.ts').then((m) => m.sweepLimits()).catch((e) => console.error('[limits]', e))
        void sweepReplicas().catch((e) => console.error('[replica]', e))
      }
    }
    if (now - lastScale > 30_000 && scalingOn()) {
      lastScale = now
      if (await leading().catch(() => false)) {
        void scaleOnce().then((did) => {
          // Changes are always logged; the steady state once every ten minutes.
          if (did.includes('->') || did.includes('refused') || now - lastScaleLog > 10 * 60_000) {
            lastScaleLog = now
            console.log(`[scale] ${did}`)
          }
        }).catch((e) => console.error('[scale]', String(e).slice(0, 200)))
      }
    }
    if (now - lastInitiative > 10 * 60_000 && process.env.IMPULSE_INITIATIVE !== '0') {
      lastInitiative = now
      if (await leading().catch(() => false)) void initiative().catch((e) => console.error('[initiative]', e))
    }
    if (running.size < concurrency) {
      const job = await jobs.claim(WORKER)
      if (job) {
        busy++
        const p = runJob(job).finally(() => { running.delete(p); busy-- })
        running.add(p)
        return true
      }
    }
    return false
  }
  // The database going away for a moment (a restart, a move, a network blink) must not end this loop: an
  // error here once took the whole process down, and with it every page and call. It is logged, the loop
  // waits a little longer each time (up to five seconds), and carries on when the database is back.
  let failures = 0
  while (!stopping) {
    try {
      if (await turn()) continue
      failures = 0
    } catch (err) {
      failures++
      if (failures === 1 || failures % 20 === 0) console.error(`[worker] the loop hit an error (${failures} in a row); carrying on:`, String(err instanceof Error ? err.message : err).slice(0, 200))
      await new Promise((r) => setTimeout(r, Math.min(5000, 250 * failures)))
      continue
    }
    await new Promise((r) => setTimeout(r, running.size >= concurrency ? 500 : 250))
  }
  // Asked to stop: let another copy lead at once, say so, finish what is running, and take our line away.
  await stopLeading()
  await say()
  await Promise.allSettled(running)
  await leave().catch(() => {})
}

export function stopWorker() {
  stopping = true
  leaving.now = true
}

/** How many jobs this copy is running right now. */
let busy = 0
export const runningJobs = () => busy


if (import.meta.main) {
  process.on('SIGTERM', stopWorker)
  process.on('SIGINT', stopWorker)
  await import('./routes.ts') // the vault, connectors and others wire themselves in
  console.log(`[worker] ${WORKER} started`)
  await workLoop()
}

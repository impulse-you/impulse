// The background process: runs jobs (agent wakes, tasks), fires schedules,
// sends the waiting-on-you nudge, reports interrupted tasks, and runs the
// initiative loop that lets the agent start conversations on its own.
import { hostname } from 'node:os'
import { events, jobs, tasks, users, type Job, type User } from './db/repo.ts'
import { q } from './db/pool.ts'
import { agentTurn } from './agent/turn.ts'
import { reportOrphan, runTask } from './agent/task.ts'
import { advanceSchedule } from './agent/tools.ts'
import { decide, SpendCapReached } from './agent/claude.ts'
import { localHour } from './agent/policy.ts'
import { config } from './config.ts'

const WORKER = `${hostname()}:${process.pid}`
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
    if (job.kind === 'agent_turn' && job.userId) await agentTurn(job.userId)
    else if (job.kind === 'task_run') await runTask(job, beat)
    else {
      const h = handlers.get(job.kind)
      if (!h) throw new Error(`no handler for job ${job.kind}`)
      await h(job, beat)
    }
    await jobs.done(job.id)
  } catch (err) {
    console.error(`[worker] ${job.kind} ${job.id} failed:`, err)
    if (err instanceof SpendCapReached) await jobs.failed(job.id, String(err), 3600_000)
    else await jobs.failed(job.id, String(err), 30_000 * 2 ** job.attempts)
  } finally {
    clearInterval(timer)
  }
}

/** Fires due schedules as timer events on the owner's agent. */
export async function fireSchedules(now = new Date()) {
  const due = await q<{ id: string; user_id: string; kind: string; title: string; cron: string | null; payload: { instructions?: string } | null; time_zone: string }>(
    `SELECT s.id, s.user_id, s.kind, s.title, s.cron, s.payload, u.time_zone FROM schedules s JOIN users u ON u.id = s.user_id
     WHERE s.active AND s.next_run_at <= $1 AND u.status = 'active' ORDER BY s.next_run_at LIMIT 100`, [now])
  for (const s of due) {
    await advanceSchedule(s.id, s.cron, s.time_zone)
    await events.add(s.user_id, 'timer', { scheduleId: s.id, kind: s.kind, title: s.title, instructions: s.payload?.instructions })
  }
  return due.length
}

/** One reminder ~30 minutes after a task started waiting on the person, never more (R9.10). */
export async function sendNudges() {
  const waiting = await tasks.needingNudge(NUDGE_AFTER_MS)
  for (const t of waiting) {
    const user = await users.byId(t.userId)
    // Only if the person has not written since the task started waiting.
    if (user?.lastUserMsgAt && user.lastUserMsgAt > t.updatedAt) {
      await tasks.update(t.id, { nudged_at: new Date() })
      continue
    }
    await tasks.update(t.id, { nudged_at: new Date() })
    await events.add(t.userId, 'nudge', { taskId: t.id, title: t.title, waitingFor: t.waitingFor, replyTo: t.startedBy })
  }
  return waiting.length
}

export async function reportOrphans() {
  for (const job of await jobs.orphanedTasks()) {
    await reportOrphan(job)
    await jobs.done(job.id)
  }
}

/**
 * The initiative loop. For people who have been quiet for a few hours, in
 * their daytime, a cheap model looks at what is known and decides whether
 * there is something worth raising. Only then is the main agent woken (and
 * the send policy still caps how often it may speak first).
 */
export async function initiative(now = new Date(), check = initiativeCheck) {
  const candidates = await q<User & { last_check: Date | null }>(
    `SELECT u.id, u.time_zone as "timeZone", u.name, u.last_user_msg_at as "lastUserMsgAt", u.last_agent_msg_at as "lastAgentMsgAt",
       (SELECT max(created_at) FROM events e WHERE e.user_id = u.id AND e.kind IN ('initiative','initiative_check')) as last_check
     FROM users u WHERE u.status = 'active' AND u.last_user_msg_at IS NOT NULL
       AND u.last_user_msg_at < $1 AND coalesce(u.last_agent_msg_at, u.last_user_msg_at) < $1`,
    [new Date(now.getTime() - INITIATIVE_QUIET_MS)],
  )
  let woke = 0
  for (const u of candidates) {
    const h = localHour(now, u.timeZone)
    if (h < 9 || h >= 21) continue
    if (u.last_check && now.getTime() - u.last_check.getTime() < INITIATIVE_QUIET_MS) continue
    const verdict = await check(u.id, now)
    if (verdict.worth) {
      await events.add(u.id, 'initiative', { reason: verdict.reason })
      woke++
    } else {
      await q(`INSERT INTO events (id, user_id, kind, payload, created_at, consumed_at) VALUES (gen_random_uuid(), $1, 'initiative_check', $2, $3, $3)`, [u.id, JSON.stringify({ reason: verdict.reason }), now])
    }
  }
  return woke
}

async function initiativeCheck(userId: string, now: Date): Promise<{ worth: boolean; reason: string }> {
  const u = (await users.byId(userId))!
  const mem = await q<{ kind: string; text: string }>(`SELECT kind, text FROM memory_notes WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 25`, [userId])
  const recent = await q<{ direction: string; body: string | null; created_at: Date }>(`SELECT direction, body, created_at FROM messages WHERE user_id = $1 ORDER BY created_at DESC LIMIT 12`, [userId])
  const sched = await q<{ title: string; next_run_at: Date | null }>(`SELECT title, next_run_at FROM schedules WHERE user_id = $1 AND active LIMIT 10`, [userId])
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: u.timeZone, weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(now)
  return decide<{ worth: boolean; reason: string }>({
    userId,
    purpose: 'initiative_check',
    model: config.models.fast,
    system: 'You decide whether a personal assistant should message its person right now, unprompted. Say worth=true only for something concrete and useful now: a timely offer that fits what is known about them and the moment (their local day and time), a finding, a deadline, something they would thank you for. Not small talk, not repeating what was just discussed. Most of the time the answer is false.',
    input: `Local time: ${local}.\nMemory:\n${mem.map((m) => `- [${m.kind}] ${m.text}`).join('\n') || '(none)'}\nSchedules:\n${sched.map((s) => `- ${s.title}`).join('\n') || '(none)'}\nRecent messages (newest first):\n${recent.map((m) => `- ${m.direction === 'in' ? 'Them' : 'Assistant'}: ${(m.body ?? '').slice(0, 200)}`).join('\n')}`,
    schema: { type: 'object', properties: { worth: { type: 'boolean' }, reason: { type: 'string', description: 'What to raise, in one line, or why not.' } }, required: ['worth', 'reason'], additionalProperties: false },
  })
}

let stopping = false

export async function workLoop(concurrency = Number(process.env.IMPULSE_WORKERS ?? 4)) {
  const running = new Set<Promise<void>>()
  let lastTick = 0
  let lastInitiative = 0
  while (!stopping) {
    const now = Date.now()
    if (now - lastTick > 15_000) {
      lastTick = now
      await Promise.allSettled([fireSchedules(), sendNudges(), reportOrphans()])
    }
    if (now - lastInitiative > 10 * 60_000 && process.env.IMPULSE_INITIATIVE !== '0') {
      lastInitiative = now
      void initiative().catch((e) => console.error('[initiative]', e))
    }
    if (running.size < concurrency) {
      const job = await jobs.claim(WORKER)
      if (job) {
        const p = runJob(job).finally(() => running.delete(p))
        running.add(p)
        continue
      }
    }
    await new Promise((r) => setTimeout(r, running.size >= concurrency ? 500 : 1000))
  }
  await Promise.allSettled(running)
}

export function stopWorker() {
  stopping = true
}


if (import.meta.main) {
  process.on('SIGTERM', stopWorker)
  process.on('SIGINT', stopWorker)
  await import('./routes.ts') // the vault, connectors and others wire themselves in
  console.log(`[worker] ${WORKER} started`)
  await workLoop()
}

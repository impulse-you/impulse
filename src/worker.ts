// The background process: runs jobs (agent wakes, tasks), fires schedules,
// sends the waiting-on-you nudge, reports interrupted tasks, and runs the
// initiative loop that lets the agent start conversations on its own.
import { onTick, ticks } from './ticks.ts'
import { REPLICA, leaving } from './replica.ts'
import { leading, stopLeading } from './leader.ts'
import { events, jobs, loops, memory, messages, quietUsers, schedules, tasks, users, type Job } from './db/repo.ts'
import { agentTurn } from './agent/turn.ts'
import { reportOrphan, runTask } from './agent/task.ts'
import { claimSchedule } from './agent/tools.ts'
import { decide, SpendCapReached } from './agent/claude.ts'
import { localHour, MAIL_WORTH_RAISING } from './agent/policy.ts'
import { config } from './config.ts'

const WORKER = REPLICA
export const NUDGE_AFTER_MS = 30 * 60_000
/** How long Impulse waits on a person before letting something go. */
export const LET_GO_AFTER_MS = 48 * 3600_000
const INITIATIVE_QUIET_MS = 4 * 3600_000

/** Job kinds other modules handle (observations, connectors, voice). */
const handlers = new Map<string, (job: Job, beat: () => Promise<void>) => Promise<void>>()
export function onJob(kind: string, f: (job: Job, beat: () => Promise<void>) => Promise<void>) {
  handlers.set(kind, f)
}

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
  const busy = status === 429 || status === 529 || /\s(429|529):|rate_limit_error|overloaded_error|\(#130429\)|\(#131056\)|too many requests/i.test(text)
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
    const pause = pauseFor(job, err)
    if (pause !== undefined) {
      // Not a failure: a provider asked us to slow down. Back in the queue, the try not counted.
      console.warn(`[worker] ${job.kind} ${job.id} put back for ${Math.round(pause / 1000)} s: ${String(err instanceof Error ? err.message : err).slice(0, 140)}`)
      await jobs.later(job.id, String(err), pause)
      return
    }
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
export async function initiative(now = new Date(), check = initiativeCheck, limit = Number(process.env.IMPULSE_INITIATIVE_BATCH) || 1000) {
  // Taken and marked in the database, in their daytime only, longest-waiting first (see quietUsers).
  const batch = await quietUsers(new Date(now.getTime() - INITIATIVE_QUIET_MS), now, limit)
  let woke = 0
  // Several at once: each is a call to a fast model, and one at a time would not get through a large batch.
  let next = 0
  const one = async () => {
    while (next < batch.length) {
      const u = batch[next++]!
      try {
        const verdict = await check(u.id, now)
        if (verdict.worth) {
          await events.add(u.id, 'initiative', { reason: verdict.reason })
          woke++
        } else {
          await events.note(u.id, 'initiative_check', { reason: verdict.reason }, now)
        }
      } catch (err) {
        console.error('[initiative]', u.id, String(err).slice(0, 160))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(16, batch.length) }, one))
  return woke
}

export async function initiativeCheck(userId: string, now: Date): Promise<{ worth: boolean; reason: string }> {
  const u = (await users.byId(userId))!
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
    'Conversation (oldest first):',
    recent.map((m) => `${m.direction === 'in' ? 'Them' : 'You'}: ${String(m.body ?? '').replace(/\s+/g, ' ').slice(0, 220)}`).join('\n') || '(none)',
  ]
  return decide<{ worth: boolean; reason: string }>({
    userId,
    purpose: 'initiative_check',
    model: config.models.fast,
    system: INITIATIVE_RULE,
    input: lines.join('\n'),
    schema: { type: 'object', properties: { worth: { type: 'boolean' }, reason: { type: 'string', description: 'Exactly what to do or raise, in one line, or why not.' } }, required: ['worth', 'reason'], additionalProperties: false },
  })
}

/**
 * When Impulse should speak first. It used to say "most of the time the answer is false", and over a day and
 * a half with an unfinished order, a flight check-in asked for on a call and a failed order, it said nothing.
 */
export const INITIATIVE_RULE = `You decide whether a personal assistant should message its person right now, without being asked. A good assistant does not wait to be asked: it comes back to things, and it would rather mention something twice than let a deadline pass in silence.

Say worth=true when any of these holds:
1. Something they asked for is not done and has a time on it today or tomorrow (a flight, a check-in, a booking, a bill, a delivery). Raise it now, with the next step or the one thing needed from them, even if it was already mentioned before: the time on it is the reason, and a night or a working day has passed.
2. Something they asked you to find or arrange is still waiting on their choice or their go-ahead, and it has a date in the next few days that will not wait (a hotel, a flight or a train, a table, tickets: these sell out and their prices move). Options you sent that they have not chosen from are an open item, not a finished one, even though your last message already asked. Once a few hours have passed in silence, come back to it: name the date and the one thing you need from them ("Still thinking about Udaipur? 2 Dec is close, so tell me which hotel and I'll take it from there"). Once only: if you have already come back to it and they have not answered, leave it, unless its date is now today or tomorrow.
3. Something they asked for failed or stalled the last time you spoke, and hours have passed. Telling them it failed is not the same as coming back to it: offer another try or another way.
4. Something you helped them with has just happened (a flight landed, an appointment, an exam or an interview was today, an arrival form was used at immigration): a short, warm follow-up once it is over, at a reasonable hour, is welcome ("Welcome back. Hope immigration went smoothly"). Once, and only for things you actually helped with.
5. It has been several hours since the last exchange, it is a reasonable hour for them, and there is one specific, useful thing to offer that fits what is known about them and the moment (their plans, the day of the week, something they mentioned wanting).

Something found in their mail counts only when it meets this bar: ${MAIL_WORTH_RAISING}

Say worth=false when the only thing to say would be small talk; when the last exchange was within the past hour or two and nothing has changed since; when the only candidate is already listed under "Waiting on them for" (that is followed up separately) and has no time on it; or when they asked not to be contacted.

In reason, say in one line exactly what to do or raise, most pressing first.`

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

/**
 * How many jobs one copy runs at once. A worker spends nearly all its time waiting for the model, so this is
 * far above the number of processor cores: measured with a stand-in model (scripts/load/throughput.ts), one
 * copy with 64 workers answered 9.3 messages a second at 22% of one core and 530 MB, against 3 a second with 16.
 */
export const DEFAULT_WORKERS = 64

export async function workLoop(concurrency = Number(process.env.IMPULSE_WORKERS) || DEFAULT_WORKERS) {
  const running = new Set<Promise<void>>()
  const taskSlots = Math.max(1, Math.floor(concurrency * (Number(process.env.IMPULSE_TASK_SHARE) || 0.5)))
  let tasksRunning = 0
  let lastTick = 0
  let lastInitiative = 0
  let periodic = false
  let initiating = false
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
      // In the background, so this copy keeps taking work and saying it is alive while it runs; and never two
      // passes at once.
      if (!periodic && (await leading().catch(() => false))) {
        periodic = true
        void Promise.allSettled([fireSchedules(), sendNudges(), letGo(), reportOrphans()]).finally(() => (periodic = false))
      }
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
        void reportUnknownZones().catch((e) => console.error('[zones]', e))
        void sweepReplicas().catch((e) => console.error('[replica]', e))
      }
    }
    if (now - lastScale > 30_000 && scalingOn()) {
      lastScale = now
      if (await leading().catch(() => false)) {
        void scaleOnce().then((did) => {
          // Changes are always logged; the steady state once every ten minutes.
          if (did.includes('->') || did.includes('refused') || did.includes('waiting for them') || now - lastScaleLog > 10 * 60_000) {
            lastScaleLog = now
            console.log(`[scale] ${did}`)
          }
        }).catch((e) => console.error('[scale]', String(e).slice(0, 200)))
      }
    }
    if (now - lastInitiative > 10 * 60_000 && process.env.IMPULSE_INITIATIVE !== '0') {
      lastInitiative = now
      if (!initiating && (await leading().catch(() => false))) {
        initiating = true
        void initiative().catch((e) => console.error('[initiative]', e)).finally(() => (initiating = false))
      }
    }
    if (running.size < concurrency) {
      // A task holds its worker for minutes (a browser at work); a reply for seconds. Tasks may take at most
      // half the workers, so a burst of them can never leave replies waiting.
      const job = await jobs.claim(WORKER, undefined, { tasks: tasksRunning < taskSlots })
      if (job) {
        busy++
        const isTask = job.kind === 'task_run'
        if (isTask) tasksRunning++
        const p = runJob(job).finally(() => {
          running.delete(p)
          busy--
          if (isTask) tasksRunning--
        })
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

// Work runs as tasks, never in the chat: research, an email, a plan, an order, anything on a website. Asking for one
// answers at once with its card, and the work goes on in the model's work lane while the chat stays free. One task
// works at a time, in the order asked; each kind of task has its own worker (registered by the module that does it),
// and what it came to is said in the chat when it ends, with a notification if the person is elsewhere.
//
// A worker is written to be stopped at any step and taken up again from its saved state, because the phone may stop
// the app: background.ts keeps the app working in the background where the phone allows it.
import { AppState } from 'react-native'
import { notifyAt } from '@/lib/notify'
import { emitLive } from '@/lib/live'
import { messages, tasks, type Task, type TaskKind } from '../db/repo'
import { ModelError } from '../model/types'
import { dbGeneration } from '../db/sql'

export interface WorkerResult {
  /** What it came to, in Impulse's words, for the chat and the task's page. */
  result: string
  /** Stopped short: why, in plain words. */
  failed?: boolean
}
/** A worker either finishes (a result), or pauses for the person (waiting), saving where it is in the task's state. */
export type Worker = (t: Task, signal: AbortSignal) => Promise<WorkerResult | { waiting: string }>

const workers = new Map<TaskKind, Worker>()
export function addWorker(kind: TaskKind, w: Worker) {
  workers.set(kind, w)
}

/** Hooks the background job uses: told when work starts and when there is none left. */
let onBusy: ((busy: boolean, title?: string) => void) | undefined
export function whenBusy(f: (busy: boolean, title?: string) => void) {
  onBusy = f
}

let running: Promise<void> | undefined
let current: AbortController | undefined

/** Starts a task and the work loop. Answers the task's id. */
export async function startTask(t: { title: string; goal: string; kind: TaskKind; messageId?: string | null; state?: Record<string, unknown> }): Promise<string> {
  const id = await tasks.add({ ...t, status: 'running' })
  kickWork()
  return id
}

/** Runs every running task, one at a time, until none is left. Safe to call as often as wanted. */
export function kickWork(): Promise<void> {
  running ??= (async () => {
    try {
      for (let t = (await tasks.running())[0]; t; t = (await tasks.running())[0]) {
        if (!(await runOne(t))) break
      }
    } finally {
      running = undefined
      onBusy?.(false)
    }
  })()
  return running
}

/** Stops the task now working, keeping its place (the app is being stopped). */
export function pauseWork() {
  current?.abort()
}

/** Runs one task. Answers false when it was paused and the loop must stop for now. */
async function runOne(t: Task): Promise<boolean> {
  const worker = workers.get(t.kind) ?? workers.get('other')
  if (!worker) {
    await finish(t, { result: 'I could not start this kind of work on this phone.', failed: true })
    return true
  }
  onBusy?.(true, t.title)
  const mine = new AbortController()
  current = mine
  const gen = dbGeneration()
  try {
    const out = await worker(t, mine.signal)
    // Everything was erased while it worked: what it came to belongs to nobody now.
    if (dbGeneration() !== gen) return false
    if ('waiting' in out) {
      await tasks.set(t.id, { status: 'waiting_on_user', waitingFor: out.waiting })
      emitLive({ t: 'list' })
      return true
    }
    await finish(t, out)
    return true
  } catch (e) {
    if (dbGeneration() !== gen) return false
    // Paused by the phone, or the model was stopped: the task stays running and is taken up again.
    if (mine.signal.aborted || (e instanceof ModelError && e.kind === 'stopped')) return false
    await finish(t, { result: `I could not finish this. ${e instanceof ModelError ? e.message : 'Something went wrong on the phone.'}`, failed: true })
    return true
  } finally {
    if (current === mine) current = undefined
  }
}

/** Ends a task and says what it came to, in the chat and, when the app is not in front, as a notification. */
export async function finish(t: Task, out: WorkerResult): Promise<void> {
  await tasks.set(t.id, { status: out.failed ? 'failed' : 'done', result: out.result, waitingFor: null })
  // What it came to is said in words. The task's card is already in the chat where it was asked for, and a card is
  // drawn in place of its message's words, so a second one here would hide them.
  await messages.add({ sender: 'impulse', text: out.result })
  emitLive({ t: 'thread', id: 'impulse' })
  emitLive({ t: 'list' })
  if (AppState.currentState !== 'active') {
    await notifyAt({ body: out.failed ? `${t.title} could not be finished.` : `${t.title} is done.`, neutral: out.failed ? 'A task could not be finished.' : 'A task is done.', open: `/task/${t.id}` })
  }
}

// A task as its page and the tasks list show it, on the web, in the app and on the read-only page a link opens
// (Instinct's task page: why, "Noticed …", suggested steps, decisions and updates with their sources, the doc it made,
// and Start). One shape and one set of words for every surface.
import type { SourceKind } from './doc.ts'

/** The states a task can be in, as stored. `suggested` waits for the person's Start; `dismissed` they hid. */
export type TaskStatus = 'suggested' | 'running' | 'waiting_on_user' | 'done' | 'failed' | 'cancelled' | 'dismissed'

/** What each state is called where people see it. */
export const TASK_LABEL: Record<TaskStatus, string> = {
  suggested: 'Suggested',
  running: 'Working',
  waiting_on_user: 'Needs input',
  done: 'Done',
  failed: 'Stopped',
  cancelled: 'Cancelled',
  dismissed: 'Hidden',
}

/**
 * How many suggestions may wait for a Start at once, and how long one untouched is kept before it is let go. A list of
 * suggestions nobody started is noise, not help: past these, Impulse suggests less, never more.
 */
export const SUGGESTED_OPEN = 5
export const SUGGESTED_DAYS = 14

/** Which list a task sits in on the tasks page: what is under way first, then what Impulse suggests, then the rest. */
export const taskGroup = (s: TaskStatus): 'important' | 'suggested' | 'finished' =>
  s === 'running' || s === 'waiting_on_user' ? 'important' : s === 'suggested' ? 'suggested' : 'finished'

export interface TaskStep {
  text: string
  done?: boolean
}

export interface TaskUpdate {
  text: string
  /** Where it came from, as the person would name it: "Gmail", "Calendar", "Leap's mail". */
  source?: { label: string; kind?: SourceKind }
  /** ISO time. */
  at: string
}

/** One task as a row of the list. */
export interface TaskRow {
  id: string
  title: string
  status: TaskStatus
  /** One line on where it stands: what it waits for, or the start of why. */
  line?: string
  /** ISO time of the last change. */
  at: string
  doc?: { id: string; title: string }
}

/** One task as its page shows it. */
export interface TaskView extends TaskRow {
  why?: string
  /** ISO time Impulse noticed it. */
  noticedAt?: string
  steps: TaskStep[]
  /** What Impulse will do once it is started: "I'll draft the homepage text and report back." */
  offer?: string
  updates: TaskUpdate[]
  doc?: { id: string; title: string; url?: string }
  /** What a finished or failed task came to, in Impulse's words. */
  result?: string
  /** What a task waiting on the person needs from them. */
  waitingFor?: string
  /** What the person can do on it now. */
  can: { start: boolean; hide: boolean; done: boolean; remind: boolean }
}

/**
 * The heading over what a task came to or waits for, the same on every page of it. A task made before task pages
 * has only its title and this, so without it the page was empty (the owner, 2026-12-14).
 */
export const TASK_OUTCOME = { done: 'What Impulse did', failed: 'Why it stopped', waiting: 'What Impulse needs from you' } as const

/** What may be done to a task in a given state. */
export const taskCan = (s: TaskStatus): TaskView['can'] => ({
  start: s === 'suggested',
  hide: s === 'suggested',
  // Not while it works: the work would finish over it. They can ask Impulse to stop it instead.
  done: s === 'suggested' || s === 'waiting_on_user',
  remind: s === 'suggested' || s === 'waiting_on_user',
})

/** The words on the page of a task opened from a chat app, where it cannot be started by a button. */
export const START_IN_CHAT = 'To start it, reply "start" to Impulse in your chat.'

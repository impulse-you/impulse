// Opening what the app keeps, once, as it starts: the database and its migrations, the person's profile (made with the
// phone's time zone the first time), what has outlived its keeping (once a day), and the work left from last time (a
// message not answered yet, a task cut off). Everything else waits on ready().
import { getCalendars } from 'expo-localization'
import { applyRetention } from './db/retention'
import { migrate } from './db/migrations'
import { messages, profile, settings } from './db/repo'
import { emitLive } from '@/lib/live'
import { openDb, setDb, type Db } from './db/sql'
import { kickChat } from './engine/turn'
import { kickWork, whenBusy } from './work/runner'
import { startBackground, stopBackground } from './work/background'
import './work/workers'

let opening: Promise<void> | undefined

/** For tests: a database already open. */
export function startWith(d: Db): Promise<void> {
  setDb(d)
  opening = boot(d)
  return opening
}

// Work keeps the app going in the background while it runs, and lets it go when there is none.
whenBusy((busy, title) => void (busy ? startBackground(title ?? 'A task') : stopBackground()).catch(() => undefined))

async function boot(d: Db) {
  await migrate(d)
  await profile.ensure(getCalendars()[0]?.timeZone ?? 'UTC')
  const today = new Date().toISOString().slice(0, 10)
  if ((await settings.get('retention:day')) !== today) {
    await applyRetention()
    await settings.set('retention:day', today)
  }
}

/** Resolves once the database is open. Opens it the first time. */
export function ready(): Promise<void> {
  opening ??= (async () => {
    // Loaded here so the tests, which open their own database, never load the phone's SQLite.
    const { openPhoneDb } = await import('./db/expo')
    const d = await openPhoneDb()
    setDb(d)
    await boot(d)
  })().catch((e: unknown) => {
    opening = undefined
    throw e
  })
  return opening
}

/** Takes up what was left: messages not answered and tasks cut off. Called once the model is there. */
/** The first words in the chat, so it never opens empty. */
export const WELCOME = "Hi, I'm Impulse. I live on this phone and think right here, so what you tell me stays on it. I can look things up, keep track of your plans, remind you, and take care of things on the web while you get on with your day. What should I call you?"

export function resume() {
  void (async () => {
    if (!(await messages.page({ limit: 1 })).items.length) {
      await messages.add({ sender: 'impulse', text: WELCOME })
      emitLive({ t: 'thread', id: 'impulse' })
    }
  })().catch(() => undefined)
  void kickChat().catch(() => undefined)
  void kickWork().catch(() => undefined)
  void (async () => {
    const { theModel } = await import('./model')
    const { learnFromMail } = await import('./connect/sync')
    const { maybeBrief, scheduleBriefNotice } = await import('./brief')
    const { armReminders } = await import('./reminders')
    await armReminders().catch(() => undefined)
    const m = await theModel()
    await scheduleBriefNotice().catch(() => undefined)
    if (m) await maybeBrief(m).catch(() => undefined)
    if (m) await learnFromMail(m)
  })().catch(() => undefined)
}

/** For erase: the next start opens a fresh database. */
/** Closes the database, so erasing can delete its file. */
export async function closeLocal(): Promise<void> {
  opening = undefined
  const d = openDb()
  setDb(undefined)
  await d?.close?.().catch(() => undefined)
}

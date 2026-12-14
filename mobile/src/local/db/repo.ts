// Every query the on-device app runs, by table. The shapes the screens draw (ChatItem, TaskRow, TaskView) are made
// here from rows, so the screens, written for the server's answers, draw the phone's the same way.
import type { ChatCard, ChatFile, ChatItem } from '@shared/chat'
import { rank, type Note } from '@shared/notes'
import { notKept, sensitive } from '@shared/sensitive'
import { taskCan, type TaskRow, type TaskStatus, type TaskStep, type TaskUpdate, type TaskView } from '@shared/task'
import { db, newRowId, nowIso, type Param } from './sql'

const json = <T>(v: string | null | undefined, fallback: T): T => {
  if (!v) return fallback
  try {
    return JSON.parse(v) as T
  } catch {
    return fallback
  }
}
const str = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v))

// ---- Settings --------------------------------------------------------------------------------------------------

export const settings = {
  async get(key: string): Promise<string | undefined> {
    return (await db().get<{ value: string }>('select value from settings where key = ?', [key]))?.value
  },
  async set(key: string, value: string): Promise<void> {
    await db().run('insert into settings (key, value) values (?, ?) on conflict (key) do update set value = excluded.value', [key, value])
  },
  async remove(key: string): Promise<void> {
    await db().run('delete from settings where key = ?', [key])
  },
}

// ---- The person ------------------------------------------------------------------------------------------------

export interface Profile { name: string | null; phone: string | null; email: string | null; timeZone: string; briefHour: number; trustedOn: boolean; createdAt: string }
type ProfileRow = { name: string | null; phone: string | null; email: string | null; time_zone: string; brief_hour: number; trusted_on: number; created_at: string }

export const profile = {
  async get(): Promise<Profile | undefined> {
    const r = await db().get<ProfileRow>('select * from profile where id = 1')
    return r ? { name: r.name, phone: r.phone, email: r.email, timeZone: r.time_zone, briefHour: r.brief_hour, trustedOn: !!r.trusted_on, createdAt: r.created_at } : undefined
  },
  /** The profile, made on first use with the phone's time zone. */
  async ensure(timeZone: string): Promise<Profile> {
    await db().run('insert into profile (id, time_zone, created_at) values (1, ?, ?) on conflict (id) do nothing', [timeZone, nowIso()])
    return (await profile.get())!
  },
  async set(f: Partial<{ name: string | null; phone: string | null; email: string | null; timeZone: string; briefHour: number; trustedOn: boolean }>): Promise<void> {
    const cols: Record<string, Param> = {}
    if ('name' in f) cols.name = f.name ?? null
    if ('phone' in f) cols.phone = f.phone ?? null
    if ('email' in f) cols.email = f.email ?? null
    if (f.timeZone) cols.time_zone = f.timeZone
    if (typeof f.briefHour === 'number') cols.brief_hour = f.briefHour
    if (typeof f.trustedOn === 'boolean') cols.trusted_on = f.trustedOn ? 1 : 0
    const keys = Object.keys(cols)
    if (keys.length) await db().run(`update profile set ${keys.map((k) => `${k} = ?`).join(', ')} where id = 1`, Object.values(cols))
  },
}

// ---- The conversation ------------------------------------------------------------------------------------------

type MessageRow = {
  id: string; cid: string | null; at: string; sender: string; kind: string; text: string
  files: string | null; audio: string | null; card: string | null; reply: string | null; reactions: string | null
  topic_id: string | null; read_at: string | null
}

export interface NewMessage {
  cid?: string | undefined
  at?: string
  sender: 'me' | 'impulse'
  kind?: ChatItem['kind']
  text: string
  files?: ChatFile[] | undefined
  audio?: ChatFile | undefined
  card?: ChatCard | undefined
  reply?: ChatItem['reply'] | undefined
  topicId?: string | null | undefined
}

export interface TopicInfo { id: string; name: string | null; count: number }

function itemOf(r: MessageRow, topics: Map<string, TopicInfo>): ChatItem {
  const t = r.topic_id ? topics.get(r.topic_id) : undefined
  return {
    id: r.id,
    ...(r.cid ? { cid: r.cid } : {}),
    at: r.at,
    ...(r.read_at ? { readAt: r.read_at } : {}),
    from: r.sender,
    channel: 'app',
    kind: r.kind as ChatItem['kind'],
    text: r.text,
    ...(r.files ? { files: json<ChatFile[]>(r.files, []) } : {}),
    ...(r.audio ? { audio: json<ChatFile | undefined>(r.audio, undefined)! } : {}),
    ...(r.card ? { card: json<ChatCard | undefined>(r.card, undefined)! } : {}),
    ...(r.reply ? { reply: json<ChatItem['reply']>(r.reply, undefined)! } : {}),
    ...(r.reactions ? { reactions: json<Array<{ emoji: string; from: string }>>(r.reactions, []) } : {}),
    ...(t ? { topic: { id: t.id, count: t.count, ...(t.name ? { name: t.name } : {}) } } : {}),
  }
}

/** Every change to the conversation moves this on, so a screen asking again with the last value it saw gets "unchanged". */
async function touched(): Promise<void> {
  const v = Number((await settings.get('chat:version')) ?? '0') + 1
  await settings.set('chat:version', String(v))
}

export const messages = {
  async version(): Promise<string> {
    return (await settings.get('chat:version')) ?? '0'
  },
  /** Stores a message once: the same `cid` again answers the id it was stored under. */
  async add(m: NewMessage): Promise<string> {
    if (m.cid) {
      const had = await db().get<{ id: string }>('select id from messages where cid = ?', [m.cid])
      if (had) return had.id
    }
    const id = newRowId()
    await db().run(
      'insert into messages (id, cid, at, sender, kind, text, files, audio, card, reply, topic_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, m.cid ?? null, m.at ?? nowIso(), m.sender, m.kind ?? 'text', m.text, str(m.files), str(m.audio), str(m.card), str(m.reply), m.topicId ?? null],
    )
    await touched()
    return id
  },
  async byId(id: string): Promise<ChatItem | undefined> {
    const r = await db().get<MessageRow>('select * from messages where id = ?', [id])
    return r ? itemOf(r, await topics.map([r.topic_id])) : undefined
  },
  async row(id: string): Promise<{ id: string; text: string; sender: string; topicId: string | null; at: string; files: ChatFile[] } | undefined> {
    const r = await db().get<MessageRow>('select * from messages where id = ?', [id])
    return r ? { id: r.id, text: r.text, sender: r.sender, topicId: r.topic_id, at: r.at, files: json<ChatFile[]>(r.files, []) } : undefined
  },
  /** One page of the chat (or of one thread), oldest first, with whether there is more before it. */
  async page(o: { topic?: string | undefined; before?: string | undefined; limit?: number } = {}): Promise<{ items: ChatItem[]; more: boolean }> {
    const limit = o.limit ?? 60
    const where: string[] = []
    const params: Param[] = []
    if (o.topic) {
      // A thread is its first message and every reply in it.
      where.push('(topic_id = ? or id = (select root_id from topics where id = ?))')
      params.push(o.topic, o.topic)
    }
    if (o.before) {
      where.push('at < ?')
      params.push(o.before)
    }
    const rows = await db().all<MessageRow>(`select * from messages ${where.length ? `where ${where.join(' and ')}` : ''} order by at desc, rowid desc limit ?`, [...params, limit + 1])
    const more = rows.length > limit
    const page = rows.slice(0, limit).reverse()
    const ts = await topics.map(page.map((r) => r.topic_id))
    return { items: page.map((r) => itemOf(r, ts)), more }
  },
  /** The newest messages of the main conversation, oldest first, as the engine reads them. */
  async recent(n: number, topic?: string | null): Promise<Array<{ id: string; sender: string; text: string; at: string }>> {
    const rows = topic
      ? await db().all<MessageRow>('select * from messages where topic_id = ? or id = (select root_id from topics where id = ?) order by at desc, rowid desc limit ?', [topic, topic, n])
      : await db().all<MessageRow>('select * from messages order by at desc, rowid desc limit ?', [n])
    return rows.reverse().map((r) => ({ id: r.id, sender: r.sender, text: r.card && !r.text ? '(a card)' : r.text, at: r.at }))
  },
  /** Messages after a time, oldest first (what a summary has not taken in yet). */
  async since(at: string | null, limit = 200): Promise<Array<{ sender: string; text: string; at: string }>> {
    return db().all('select sender, text, at from messages where (? is null or at > ?) order by at asc, rowid asc limit ?', [at, at, limit])
  },
  async search(q: string, limit = 50): Promise<Array<{ id: string; at: string; from: string; text: string }>> {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    const rows = await db().all<MessageRow>("select * from messages where text like ? escape '\\' order by at desc, rowid desc limit ?", [like, limit])
    return rows.map((r) => ({ id: r.id, at: r.at, from: r.sender, text: r.text }))
  },
  async react(id: string, emoji: string, from: string): Promise<void> {
    const r = await db().get<{ reactions: string | null }>('select reactions from messages where id = ?', [id])
    if (!r) return
    const now = json<Array<{ emoji: string; from: string }>>(r.reactions, []).filter((x) => x.from !== from)
    if (emoji) now.push({ emoji, from })
    await db().run('update messages set reactions = ? where id = ?', [now.length ? JSON.stringify(now) : null, id])
    await touched()
  },
  async markRead(id: string, at = nowIso()): Promise<void> {
    await db().run('update messages set read_at = coalesce(read_at, ?) where id = ?', [at, id])
    await touched()
  },
  /** The person's messages Impulse has not taken up yet, oldest first (an answer cut off is taken up again). */
  async unanswered(): Promise<Array<{ id: string }>> {
    return db().all("select m.id from messages m left join turns t on t.message_id = m.id where m.sender = 'me' and (t.status is null or t.status = 'running') order by m.at asc")
  },
}

export const topics = {
  /** The thread a reply on `rootId` goes in, made the first time. */
  async on(rootId: string): Promise<string> {
    const had = await db().get<{ id: string }>('select id from topics where root_id = ?', [rootId])
    if (had) return had.id
    const id = newRowId()
    await db().run('insert into topics (id, root_id, created_at) values (?, ?, ?)', [id, rootId, nowIso()])
    await db().run('update messages set topic_id = ? where id = ?', [id, rootId])
    return id
  },
  async map(ids: Array<string | null>): Promise<Map<string, TopicInfo>> {
    const want = [...new Set(ids.filter((x): x is string => !!x))]
    if (!want.length) return new Map()
    const rows = await db().all<{ id: string; name: string | null; count: number }>(
      `select t.id, t.name, (select count(*) from messages m where m.topic_id = t.id) as count from topics t where t.id in (${want.map(() => '?').join(',')})`,
      want,
    )
    return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, count: Number(r.count) }]))
  },
  async list(): Promise<Array<{ id: string; name: string; count: number; at: string }>> {
    const rows = await db().all<{ id: string; name: string | null; count: number; at: string }>(
      'select t.id, t.name, count(m.id) as count, max(m.at) as at from topics t join messages m on m.topic_id = t.id group by t.id having count(m.id) >= 2 order by at desc',
    )
    return rows.map((r) => ({ id: r.id, name: r.name ?? `${r.count} messages`, count: Number(r.count), at: r.at }))
  },
  async name(id: string, name: string): Promise<void> {
    await db().run('update topics set name = ? where id = ?', [name, id])
    await touched()
  },
  /** Threads with enough said and no name yet. */
  async unnamed(min = 3): Promise<string[]> {
    const rows = await db().all<{ id: string }>('select t.id from topics t join messages m on m.topic_id = t.id where t.name is null group by t.id having count(m.id) >= ?', [min])
    return rows.map((r) => r.id)
  },
}

// ---- What Impulse knows ----------------------------------------------------------------------------------------

export type Basis = 'said' | 'inferred' | 'unconfirmed'
export interface StoredNote extends Note { basis: Basis | null; source: string | null; createdAt: string }
type NoteRow = { id: string; kind: string; subject: string | null; text: string; basis: string | null; source: string | null; created_at: string; updated_at: string }
const noteOf = (r: NoteRow): StoredNote => ({ id: r.id, kind: r.kind, subject: r.subject, text: r.text, basis: (r.basis as Basis | null) ?? null, source: r.source, createdAt: r.created_at, updatedAt: r.updated_at })
const sameWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** When imported data was last deleted. */
export const FORGOT_IMPORTED = 'imported:forgotten'

export const notes = {
  async all(): Promise<StoredNote[]> {
    return (await db().all<NoteRow>('select * from notes order by updated_at desc')).map(noteOf)
  },
  async ofKinds(kinds: string[]): Promise<StoredNote[]> {
    return (await db().all<NoteRow>(`select * from notes where kind in (${kinds.map(() => '?').join(',')}) order by updated_at desc`, kinds)).map(noteOf)
  },
  /** The notes on what `query` is about, best first (shared/notes.ts, the server's rule). */
  async search(query: string, limit = 15, only: { kinds?: string[]; except?: string[] } = {}): Promise<StoredNote[]> {
    return rank(await notes.all(), query, limit, only)
  },
  /**
   * Keeps a note, unless it must never be kept, in which case it answers why and keeps nothing: an ID, a card or a
   * code never; a health detail only when the person said it, never one noticed in a connected account (`source`). The same words of the same kind again freshen
   * the one already kept, and a person saying it lifts an inference to "said".
   */
  async keep(n: { kind: string; text: string; subject?: string | null | undefined; basis?: Basis | null | undefined; source?: string | null | undefined }): Promise<{ id: string } | { refused: string }> {
    const text = n.text.trim().slice(0, 400)
    const said = `${n.subject ?? ''} ${text}`
    const why = n.source ? sensitive(said) : notKept(said)
    if (why) return { refused: why }
    const now = nowIso()
    const same = (await db().all<NoteRow>('select * from notes where kind = ?', [n.kind])).find((r) => sameWords(r.text) === sameWords(text))
    if (same) {
      const basis = n.basis === 'said' ? 'said' : same.basis
      await db().run('update notes set updated_at = ?, basis = ?, source = case when ? is null then null else source end where id = ?', [now, basis, n.source ?? null, same.id])
      return { id: same.id }
    }
    const id = newRowId()
    await db().run('insert into notes (id, kind, subject, text, basis, source, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)', [id, n.kind, n.subject?.trim().slice(0, 80) || null, text, n.basis ?? null, n.source ?? null, now, now])
    return { id }
  },
  async forget(ids: string[]): Promise<number> {
    if (!ids.length) return 0
    return (await db().run(`delete from notes where id in (${ids.map(() => '?').join(',')})`, ids)).changes
  },
  /**
   * Deletes everything brought in from accounts and exports ("Delete imported data"), and notes when, so an import
   * still reading stops and brings none of it back (local/import.ts).
   */
  async forgetImported(): Promise<number> {
    await settings.set(FORGOT_IMPORTED, nowIso())
    return (await db().run('delete from notes where source is not null')).changes
  },
}

// ---- Reminders and routines ------------------------------------------------------------------------------------

export interface Schedule { id: string; what: string; words: string; setBy: 'person' | 'impulse'; at: string | null; cron: string | null; nextAt: string | null; notification: string | null; doneAt: string | null }
type ScheduleRow = { id: string; what: string; words: string; set_by: string; at: string | null; cron: string | null; next_at: string | null; notification: string | null; done_at: string | null }
const scheduleOf = (r: ScheduleRow): Schedule => ({ id: r.id, what: r.what, words: r.words, setBy: r.set_by as Schedule['setBy'], at: r.at, cron: r.cron, nextAt: r.next_at, notification: r.notification, doneAt: r.done_at })

export const schedules = {
  async add(s: { what: string; words: string; setBy: Schedule['setBy']; at?: string | null; cron?: string | null; nextAt: string }): Promise<string> {
    const id = newRowId()
    await db().run('insert into schedules (id, what, words, set_by, at, cron, next_at, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)', [id, s.what, s.words, s.setBy, s.at ?? null, s.cron ?? null, s.nextAt, nowIso()])
    return id
  },
  async byId(id: string): Promise<Schedule | undefined> {
    const r = await db().get<ScheduleRow>('select * from schedules where id = ?', [id])
    return r ? scheduleOf(r) : undefined
  },
  async active(): Promise<Schedule[]> {
    return (await db().all<ScheduleRow>('select * from schedules where done_at is null order by next_at asc')).map(scheduleOf)
  },
  /** Those due at or before `now`, not yet done. */
  async due(now: string): Promise<Schedule[]> {
    return (await db().all<ScheduleRow>('select * from schedules where done_at is null and next_at <= ? order by next_at asc', [now])).map(scheduleOf)
  },
  async setNotification(id: string, notification: string | null): Promise<void> {
    await db().run('update schedules set notification = ? where id = ?', [notification, id])
  },
  async moveOn(id: string, nextAt: string | null): Promise<void> {
    if (nextAt) await db().run('update schedules set next_at = ? where id = ?', [nextAt, id])
    else await db().run('update schedules set done_at = ? where id = ?', [nowIso(), id])
  },
  async cancel(id: string): Promise<void> {
    await db().run('update schedules set done_at = ? where id = ? and done_at is null', [nowIso(), id])
  },
}

// ---- Questions with a card -------------------------------------------------------------------------------------

export interface Option { label: string; reason?: string }
export interface Question { id: string; kind: string; text: string; options: Option[]; action: Record<string, unknown> | null; taskId: string | null; chose: number | null; answeredAt: string | null; usedAt: string | null; createdAt: string }
type QuestionRow = { id: string; kind: string; text: string; options: string; action: string | null; task_id: string | null; chose: number | null; answered_at: string | null; used_at: string | null; created_at: string }
const questionOf = (r: QuestionRow): Question => ({ id: r.id, kind: r.kind, text: r.text, options: json<Option[]>(r.options, []), action: json<Record<string, unknown> | null>(r.action, null), taskId: r.task_id, chose: r.chose, answeredAt: r.answered_at, usedAt: r.used_at, createdAt: r.created_at })

export const questions = {
  async add(q: { kind: string; text: string; options: Option[]; action?: Record<string, unknown> | null; taskId?: string | null }): Promise<string> {
    const id = newRowId()
    await db().run('insert into questions (id, kind, text, options, action, task_id, created_at) values (?, ?, ?, ?, ?, ?, ?)', [id, q.kind, q.text, JSON.stringify(q.options), str(q.action), q.taskId ?? null, nowIso()])
    return id
  },
  async byId(id: string): Promise<Question | undefined> {
    const r = await db().get<QuestionRow>('select * from questions where id = ?', [id])
    return r ? questionOf(r) : undefined
  },
  /** Records the answer once. Answers false when it was answered already. */
  async answer(id: string, chose: number | null): Promise<boolean> {
    return (await db().run('update questions set chose = ?, answered_at = ? where id = ? and answered_at is null', [chose, nowIso(), id])).changes === 1
  },
  /** Marks the yes used, once: answers false if it was used already, so its action can never run twice. */
  async use(id: string): Promise<boolean> {
    return (await db().run('update questions set used_at = ? where id = ? and used_at is null and answered_at is not null', [nowIso(), id])).changes === 1
  },
  async open(): Promise<Question[]> {
    return (await db().all<QuestionRow>('select * from questions where answered_at is null order by created_at desc')).map(questionOf)
  },
}

// ---- Tasks -----------------------------------------------------------------------------------------------------

export type TaskKind = 'browse' | 'research' | 'mail' | 'plan' | 'import' | 'read' | 'calculate' | 'other'
export interface Task {
  id: string; title: string; goal: string; kind: TaskKind; status: TaskStatus
  why: string | null; offer: string | null; result: string | null; waitingFor: string | null
  steps: TaskStep[]; updates: TaskUpdate[]; state: Record<string, unknown> | null; messageId: string | null
  createdAt: string; updatedAt: string
}
type TaskRowDb = { id: string; title: string; goal: string; kind: string; status: string; why: string | null; offer: string | null; result: string | null; waiting_for: string | null; steps: string; updates: string; state: string | null; message_id: string | null; created_at: string; updated_at: string }
const taskOf = (r: TaskRowDb): Task => ({
  id: r.id, title: r.title, goal: r.goal, kind: r.kind as TaskKind, status: r.status as TaskStatus,
  why: r.why, offer: r.offer, result: r.result, waitingFor: r.waiting_for,
  steps: json<TaskStep[]>(r.steps, []), updates: json<TaskUpdate[]>(r.updates, []), state: json<Record<string, unknown> | null>(r.state, null),
  messageId: r.message_id, createdAt: r.created_at, updatedAt: r.updated_at,
})

export const tasks = {
  async add(t: { title: string; goal: string; kind: TaskKind; status?: TaskStatus; why?: string | null; offer?: string | null; messageId?: string | null; state?: Record<string, unknown> | null }): Promise<string> {
    const id = newRowId()
    const now = nowIso()
    await db().run('insert into tasks (id, title, goal, kind, status, why, offer, message_id, state, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, t.title.slice(0, 120), t.goal, t.kind, t.status ?? 'running', t.why ?? null, t.offer ?? null, t.messageId ?? null, t.state ? JSON.stringify(t.state) : null, now, now])
    return id
  },
  async byId(id: string): Promise<Task | undefined> {
    const r = await db().get<TaskRowDb>('select * from tasks where id = ?', [id])
    return r ? taskOf(r) : undefined
  },
  async list(): Promise<Task[]> {
    return (await db().all<TaskRowDb>("select * from tasks where status != 'dismissed' order by updated_at desc limit 200")).map(taskOf)
  },
  async running(): Promise<Task[]> {
    return (await db().all<TaskRowDb>("select * from tasks where status = 'running' order by created_at asc")).map(taskOf)
  },
  async set(id: string, f: Partial<{ status: TaskStatus; result: string | null; waitingFor: string | null; state: Record<string, unknown> | null; title: string; why: string | null }>): Promise<void> {
    const cols: Record<string, Param> = { updated_at: nowIso() }
    if (f.status) cols.status = f.status
    if ('result' in f) cols.result = f.result ?? null
    if ('waitingFor' in f) cols.waiting_for = f.waitingFor ?? null
    if ('state' in f) cols.state = str(f.state)
    if (f.title) cols.title = f.title.slice(0, 120)
    if ('why' in f) cols.why = f.why ?? null
    await db().run(`update tasks set ${Object.keys(cols).map((k) => `${k} = ?`).join(', ')} where id = ?`, [...Object.values(cols), id])
  },
  async step(id: string, text: string, done = true): Promise<void> {
    const t = await tasks.byId(id)
    if (!t) return
    await db().run('update tasks set steps = ?, updated_at = ? where id = ?', [JSON.stringify([...t.steps, { text: text.slice(0, 200), done }].slice(-40)), nowIso(), id])
  },
  async update(id: string, text: string, source?: TaskUpdate['source']): Promise<void> {
    const t = await tasks.byId(id)
    if (!t) return
    const u: TaskUpdate = { text: text.slice(0, 400), at: nowIso(), ...(source ? { source } : {}) }
    await db().run('update tasks set updates = ?, updated_at = ? where id = ?', [JSON.stringify([...t.updates, u].slice(-40)), nowIso(), id])
  },
  row(t: Task): TaskRow {
    const line = t.status === 'waiting_on_user' ? (t.waitingFor ?? undefined) : t.status === 'done' || t.status === 'failed' ? (t.result ?? undefined) : (t.steps.at(-1)?.text ?? t.why ?? undefined)
    return { id: t.id, title: t.title, status: t.status, at: t.updatedAt, ...(line ? { line } : {}) }
  },
  view(t: Task): TaskView {
    return {
      ...tasks.row(t),
      ...(t.why ? { why: t.why } : {}),
      noticedAt: t.createdAt,
      steps: t.steps,
      ...(t.offer ? { offer: t.offer } : {}),
      updates: t.updates,
      ...(t.result ? { result: t.result } : {}),
      ...(t.waitingFor ? { waitingFor: t.waitingFor } : {}),
      can: { ...taskCan(t.status), remind: false },
    }
  },
}

// ---- Answers in progress ---------------------------------------------------------------------------------------

export const turns = {
  async begin(messageId: string): Promise<void> {
    const now = nowIso()
    await db().run("insert into turns (message_id, status, started_at, updated_at) values (?, 'running', ?, ?) on conflict (message_id) do update set status = 'running', updated_at = excluded.updated_at", [messageId, now, now])
  },
  async end(messageId: string, status: 'done' | 'failed' = 'done'): Promise<void> {
    await db().run('update turns set status = ?, updated_at = ? where message_id = ?', [status, nowIso(), messageId])
  },
  async busy(): Promise<boolean> {
    return !!(await db().get("select 1 as x from turns where status = 'running' limit 1"))
  },
  async status(messageId: string): Promise<string | undefined> {
    return (await db().get<{ status: string }>('select status from turns where message_id = ?', [messageId]))?.status
  },
}

export const summary = {
  async get(): Promise<{ text: string; upto: string | null } | undefined> {
    return db().get('select text, upto from summary where id = 1')
  },
  async set(text: string, upto: string): Promise<void> {
    await db().run('insert into summary (id, text, upto) values (1, ?, ?) on conflict (id) do update set text = excluded.text, upto = excluded.upto', [text, upto])
  },
}

// ---- Connected accounts and trusted people ---------------------------------------------------------------------

export interface Account { id: string; provider: string; label: string; secretKey: string; broken: boolean }
export const accounts = {
  async list(): Promise<Account[]> {
    const rows = await db().all<{ id: string; provider: string; label: string; secret_key: string; broken: number }>('select * from accounts order by created_at asc')
    return rows.map((r) => ({ id: r.id, provider: r.provider, label: r.label, secretKey: r.secret_key, broken: !!r.broken }))
  },
  async add(a: { provider: string; label: string; secretKey: string }): Promise<string> {
    const had = (await accounts.list()).find((x) => x.provider === a.provider && x.label === a.label)
    if (had) {
      await db().run('update accounts set broken = 0, secret_key = ? where id = ?', [a.secretKey, had.id])
      return had.id
    }
    const id = newRowId()
    await db().run('insert into accounts (id, provider, label, secret_key, created_at) values (?, ?, ?, ?, ?)', [id, a.provider, a.label, a.secretKey, nowIso()])
    return id
  },
  async broken(id: string): Promise<void> {
    await db().run('update accounts set broken = 1 where id = ?', [id])
  },
  async remove(id: string): Promise<void> {
    await db().run('delete from accounts where id = ?', [id])
  },
}

export type PersonStatus = 'asked' | 'asking_me' | 'trusted' | 'blocked'
export interface Person { id: string; name: string; phone: string | null; email: string | null; boxKey: string; status: PersonStatus; access: string; updatedAt: string }
type PersonRow = { id: string; name: string; phone: string | null; email: string | null; box_key: string; status: string; access: string; updated_at: string }
const personOf = (r: PersonRow): Person => ({ id: r.id, name: r.name, phone: r.phone, email: r.email, boxKey: r.box_key, status: r.status as PersonStatus, access: r.access, updatedAt: r.updated_at })

export const people = {
  async list(): Promise<Person[]> {
    return (await db().all<PersonRow>('select * from people order by name asc')).map(personOf)
  },
  async byKey(boxKey: string): Promise<Person | undefined> {
    const r = await db().get<PersonRow>('select * from people where box_key = ?', [boxKey])
    return r ? personOf(r) : undefined
  },
  async byId(id: string): Promise<Person | undefined> {
    const r = await db().get<PersonRow>('select * from people where id = ?', [id])
    return r ? personOf(r) : undefined
  },
  async put(p: { name: string; phone?: string | null; email?: string | null; boxKey: string; status: PersonStatus; access: string }): Promise<string> {
    const now = nowIso()
    const had = await people.byKey(p.boxKey)
    if (had) {
      await db().run('update people set name = ?, phone = ?, email = ?, status = ?, updated_at = ? where id = ?', [p.name, p.phone ?? had.phone, p.email ?? had.email, p.status, now, had.id])
      return had.id
    }
    const id = newRowId()
    await db().run('insert into people (id, name, phone, email, box_key, status, access, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, p.name, p.phone ?? null, p.email ?? null, p.boxKey, p.status, p.access, now, now])
    return id
  },
  async set(id: string, f: Partial<{ status: PersonStatus; access: string }>): Promise<void> {
    const cols: Record<string, Param> = { updated_at: nowIso() }
    if (f.status) cols.status = f.status
    if (f.access) cols.access = f.access
    await db().run(`update people set ${Object.keys(cols).map((k) => `${k} = ?`).join(', ')} where id = ?`, [...Object.values(cols), id])
  },
  async remove(id: string): Promise<void> {
    await db().run('delete from people where id = ?', [id])
  },
}
